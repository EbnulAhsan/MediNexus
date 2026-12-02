import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import type { TokenPayload } from "google-auth-library";
import type { JwtPayload, SignOptions } from "jsonwebtoken";
import {
	AuthProvider,
	Role,
	UserStatus,
} from "../../../generated/prisma/enums";
import config from "../../config";
import { googleClient } from "../../lib/googleAuth";
import { transporter } from "../../lib/nodemailer";
import { prisma } from "../../lib/prisma";
import { redisClient } from "../../lib/redis";
import { jwtUtils } from "../../utils/jwt";
import { isOtpDeliveryAvailable } from "../../utils/otp";
import type {
	IForgotPasswordPayload,
	IGoogleLoginPayload,
	ILoginUserPayload,
	IRegisterPatientPayload,
	IRequestUser,
	IResetPasswordPayload,
} from "./auth.interface";
import ejs from "ejs"
import path from "path"

const OTP_TTL_SECONDS = 5 * 60;
const OTP_COOLDOWN_SECONDS = 60;
const OTP_MAX_ATTEMPTS = 5;

const otpKey = (email: string) => `forgot-password-otp:${email}`;
const otpAttemptsKey = (email: string) => `forgot-password-attempts:${email}`;
const otpCooldownKey = (email: string) => `forgot-password-cooldown:${email}`;
const passwordChangedKey = (userId: string) => `password-changed-at:${userId}`;

const normalizeEmail = (email: string) => email.trim().toLowerCase();

const hashPassword = (password: string) =>
	bcrypt.hash(password, Number(config.bcrypt_salt_rounds) || 10);

const assertUserCanAccess = (user: {
	status: UserStatus;
	isDeleted: boolean;
}) => {
	if (user.status === UserStatus.BLOCKED) {
		throw new Error("User is blocked");
	}

	if (user.isDeleted || user.status === UserStatus.DELETED) {
		throw new Error("User is deleted");
	}
};

const createAuthTokens = (user: {
	id: string;
	name: string;
	email: string;
	role: Role;
}) => {
	const jwtPayload = {
		userId: user.id,
		name: user.name,
		email: user.email,
		role: user.role,
	};

	const accessToken = jwtUtils.createToken(
		jwtPayload,
		config.jwt_access_secret,
		config.jwt_access_expires_in as SignOptions,
	);

	const refreshToken = jwtUtils.createToken(
		jwtPayload,
		config.jwt_refresh_secret,
		config.jwt_refresh_expires_in as SignOptions,
	);

	return { accessToken, refreshToken };
};

const registerPatient = async (payload: IRegisterPatientPayload) => {
	// the request body is validated with zod in the route
	const { name, password } = payload;
	const email = normalizeEmail(payload.email);

	const isUserExists = await prisma.user.findUnique({
		where: { email },
	});

	if (isUserExists) {
		throw new Error("User with this email already exists");
	}

	const hashedPassword = await hashPassword(password);

	const createdUser = await prisma.user.create({
		data: {
			name,
			email,
			password: hashedPassword,
			role: Role.PATIENT,
			status: UserStatus.ACTIVE,
			emailVerified: false,
			patient: {
				create: {
					name,
					email,
					contactNumber: payload.patient?.contactNumber,
				},
			},
		},
		omit: { password: true },
		include: { patient: true },
	});

	const { patient, ...user } = createdUser;

	return {
		user,
		patient,
		...createAuthTokens(user),
	};
};

const loginUser = async (payload: ILoginUserPayload) => {
	const { password } = payload;
	const email = normalizeEmail(payload.email);

	const user = await prisma.user.findUnique({
		where: { email },
	});

	// same message for every credential failure, so accounts can't be probed
	if (!user?.password || !(await bcrypt.compare(password, user.password))) {
		throw new Error("Invalid email or password");
	}

	assertUserCanAccess(user);

	return createAuthTokens(user);
};

const getMe = async (user: IRequestUser) => {
	const isUserExists = await prisma.user.findUnique({
		where: {
			id: user.userId,
		},
		include: {
			patient: true,
		},
		omit: {
			password: true,
		},
	});

	if (!isUserExists) {
		throw new Error("User not found");
	}

	assertUserCanAccess(isUserExists);

	return isUserExists;
};

const refreshToken = async (token: string) => {
	const verifiedRefreshToken = jwtUtils.verifyToken(
		token,
		config.jwt_refresh_secret,
	);

	if (!verifiedRefreshToken.success || !verifiedRefreshToken.data) {
		throw new Error(
			config.node_env === "development"
				? verifiedRefreshToken.error
				: "Invalid refresh token",
		);
	}

	const data = verifiedRefreshToken.data as JwtPayload;

	const user = await prisma.user.findUnique({
		where: { id: data.userId },
	});

	if (!user || user.isDeleted || user.status !== UserStatus.ACTIVE) {
		throw new Error("User is inactive or not found");
	}

	// refresh tokens issued before a password reset are no longer accepted
	const passwordChangedAt = await redisClient.get(passwordChangedKey(user.id));

	if (passwordChangedAt && (data.iat ?? 0) < Number(passwordChangedAt)) {
		throw new Error("Session expired. Please log in again");
	}

	return createAuthTokens(user);
};

// google login--
const googleLogin = async (payload: IGoogleLoginPayload) => {
	// without a client id the token audience would not be checked
	if (!config.google_client_id) {
		throw new Error("Google login is not configured");
	}

	let googleIdTokenPayload: TokenPayload | undefined;

	try {
		const ticket = await googleClient.verifyIdToken({
			idToken: payload.idToken,
			audience: config.google_client_id,
		});

		googleIdTokenPayload = ticket.getPayload();
	} catch (error) {
		console.log("Google ID Token Verification Failed", error);

		throw new Error("Invalid or Expired Google Id Token");
	}

	if (!googleIdTokenPayload) {
		throw new Error("Invalid or Expired Google Id Token");
	}

	if (!googleIdTokenPayload.email) {
		throw new Error("Google Email not found");
	}

	if (!googleIdTokenPayload.email_verified) {
		throw new Error("Google email is not verified");
	}

	if (!googleIdTokenPayload.name) {
		throw new Error("Google user name not found");
	}

	const { sub: googleId, name } = googleIdTokenPayload;
	const email = normalizeEmail(googleIdTokenPayload.email);

	let user =
		(await prisma.user.findUnique({ where: { googleId } })) ??
		(await prisma.user.findUnique({ where: { email } }));

	if (!user) {
		// first time with this google account, so register a new patient
		user = await prisma.user.create({
			data: {
				name,
				email,
				role: Role.PATIENT,
				googleId,
				authProvider: AuthProvider.GOOGLE,
				emailVerified: true,
				patient: {
					create: { name, email },
				},
			},
		});
	}

	if (user.role !== Role.PATIENT) {
		throw new Error("Google login is only available for patients");
	}

	assertUserCanAccess(user);

	if (user.googleId && user.googleId !== googleId) {
		throw new Error("This email is linked to a different Google account");
	}

	if (!user.googleId) {
		// linking to an unverified password account would let whoever
		// registered it keep access, so the email must be proven first
		if (!user.emailVerified) {
			throw new Error(
				"Email is not verified. Reset your password to verify it, then try again",
			);
		}

		user = await prisma.user.update({
			where: { id: user.id },
			data: { googleId },
		});
	}

	return createAuthTokens(user);
};

// resolves the same way whether or not the account exists
const forgotPassword = async (payload: IForgotPasswordPayload) => {
	if (!isOtpDeliveryAvailable()) {
		throw new Error("Password reset is not available yet");
	}

	const email = normalizeEmail(payload.email);

	const isFirstRequest = await redisClient.set(otpCooldownKey(email), "1", {
		expiration: { type: "EX", value: OTP_COOLDOWN_SECONDS },
		condition: "NX",
	});

	if (!isFirstRequest) {
		throw new Error("Please wait a minute before requesting another OTP");
	}

	const user = await prisma.user.findUnique({
		where: { email },
	});

	// google-only accounts have no password to reset
	if (!user?.password || user.isDeleted || user.status !== UserStatus.ACTIVE) {
		return;
	}

	const otp = crypto.randomInt(100000, 1000000).toString();

	await redisClient.set(otpKey(email), otp, {
		expiration: { type: "EX", value: OTP_TTL_SECONDS },
	});
	await redisClient.del(otpAttemptsKey(email));

	const templatePath = path.join(process.cwd(), "src/app/templates/forgot-password.ejs");

	const html = await ejs.renderFile(templatePath, {
		otp
	})

	try {
		await transporter.sendMail({
			from: config.email_sender,
			to: user.email,
			subject: "Your password reset OTP",
			// text: `Your password reset OTP is ${otp}. It expires in 5 minutes. If you did not request this, you can ignore this email.`,

			// html: `<h1> Your password reset OTP is ${otp} </h1>`

			html
		});
	} catch (error) {
		// not rethrown, so the response doesn't reveal which emails are registered
		console.error("Failed to send password reset OTP", error);
	}
};

const resetPassword = async (payload: IResetPasswordPayload) => {
	const email = normalizeEmail(payload.email);
	const invalidOtpMessage = "Invalid or expired OTP";

	const storedOtp = await redisClient.get(otpKey(email));

	if (!storedOtp) {
		throw new Error(invalidOtpMessage);
	}

	const attempts = await redisClient.incr(otpAttemptsKey(email));
	await redisClient.expire(otpAttemptsKey(email), OTP_TTL_SECONDS);

	if (Number(attempts) > OTP_MAX_ATTEMPTS) {
		await redisClient.del(otpKey(email));
		throw new Error("Too many attempts. Please request a new OTP");
	}

	if (storedOtp !== payload.otp) {
		throw new Error(invalidOtpMessage);
	}

	const user = await prisma.user.findUnique({
		where: { email },
	});

	if (!user) {
		throw new Error(invalidOtpMessage);
	}

	assertUserCanAccess(user);

	const hashedPassword = await hashPassword(payload.newPassword);

	// deleting first makes the OTP single use, even for parallel requests
	const consumed = await redisClient.del(otpKey(email));

	if (!consumed) {
		throw new Error(invalidOtpMessage);
	}

	await prisma.user.update({
		where: { id: user.id },
		data: {
			password: hashedPassword,
			needPasswordChange: false,
			// receiving the OTP proves ownership of the email
			emailVerified: true,
		},
	});

	await redisClient.set(
		passwordChangedKey(user.id),
		Math.floor(Date.now() / 1000).toString(),
	);
	await redisClient.del(otpAttemptsKey(email));

	try {
		const templatePath = path.join(process.cwd(), "src/app/templates/password-changed.ejs");

		const html = await ejs.renderFile(templatePath, {
			name: user.name,
			changedAt: new Date().toLocaleString("en-US", {
				timeZone: "Asia/Dhaka",
				dateStyle: "medium",
				timeStyle: "short",
			}),
		});

		await transporter.sendMail({
			from: config.email_sender,
			to: user.email,
			subject: "Your password has been changed",
			html,
		});
	} catch (error) {
		// the password is already changed, so a mail failure must not fail the request
		console.error("Failed to send password changed email", error);
	}
};

export const AuthService = {
	registerPatient,
	loginUser,
	getMe,
	refreshToken,
	googleLogin,
	forgotPassword,
	resetPassword,
};
