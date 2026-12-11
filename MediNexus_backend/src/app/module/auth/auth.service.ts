import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import type { TokenPayload } from "google-auth-library";
import httpStatus from "http-status";
import type { JwtPayload, SignOptions } from "jsonwebtoken";
import {
	AuthProvider,
	Role,
	UserStatus,
} from "../../../generated/prisma/enums";
import config from "../../config";
import { googleClient } from "../../lib/googleAuth";
import { prisma } from "../../lib/prisma";
import { redisClient } from "../../lib/redis";
import { AppError } from "../../utils/AppError";
import { jwtUtils } from "../../utils/jwt";
import { sendTemplateMail } from "../../utils/mail";
import {
	isIssuedBeforePasswordChange,
	markPasswordChanged,
} from "../../utils/session";
import type {
	IForgotPasswordPayload,
	IGoogleLoginPayload,
	ILoginUserPayload,
	IRegisterPatientPayload,
	IRequestUser,
	IResetPasswordPayload,
	IVerifyEmailPayload,
} from "./auth.interface";

const OTP_TTL_SECONDS = 5 * 60;
const OTP_COOLDOWN_SECONDS = 60;
const OTP_MAX_ATTEMPTS = 5;

const otpKey = (email: string) => `forgot-password-otp:${email}`;
const otpAttemptsKey = (email: string) => `forgot-password-attempts:${email}`;
const otpCooldownKey = (email: string) => `forgot-password-cooldown:${email}`;

const registrationOtpKey = (email: string) =>
	`patient-registration-otp:${email}`;
const registrationDataKey = (email: string) =>
	`patient-registration-data:${email}`;
const registrationAttemptsKey = (email: string) =>
	`patient-registration-attempts:${email}`;
const registrationCooldownKey = (email: string) =>
	`patient-registration-cooldown:${email}`;

// what is kept in redis until the email is verified
interface IPendingPatient {
	name: string;
	email: string;
	passwordHash: string;
	contactNumber?: string;
}

const normalizeEmail = (email: string) => email.trim().toLowerCase();

const hashPassword = (password: string) =>
	bcrypt.hash(password, config.bcrypt_salt_rounds);

const generateOtp = () => crypto.randomInt(100000, 1000000).toString();

const invalidOtpError = () =>
	new AppError(httpStatus.BAD_REQUEST, "Invalid or expired OTP");

const startCooldown = async (key: string) => {
	const isFirstRequest = await redisClient.set(key, "1", {
		expiration: { type: "EX", value: OTP_COOLDOWN_SECONDS },
		condition: "NX",
	});

	if (!isFirstRequest) {
		throw new AppError(
			httpStatus.TOO_MANY_REQUESTS,
			"Please wait a minute before requesting another OTP",
		);
	}
};

const storeOtp = async (key: string, attemptsKey: string, otp: string) => {
	await redisClient.set(key, otp, {
		expiration: { type: "EX", value: OTP_TTL_SECONDS },
	});
	await redisClient.del(attemptsKey);
};

// throws unless the OTP matches; the caller still has to consume it
const assertOtpMatches = async (
	key: string,
	attemptsKey: string,
	otp: string,
) => {
	const storedOtp = await redisClient.get(key);

	if (!storedOtp) {
		throw invalidOtpError();
	}

	const attempts = await redisClient.incr(attemptsKey);
	await redisClient.expire(attemptsKey, OTP_TTL_SECONDS);

	if (Number(attempts) > OTP_MAX_ATTEMPTS) {
		await redisClient.del(key);
		throw new AppError(
			httpStatus.TOO_MANY_REQUESTS,
			"Too many attempts. Please request a new OTP",
		);
	}

	if (storedOtp !== otp) {
		throw invalidOtpError();
	}
};

// deleting makes the OTP single use, even for parallel requests
const consumeOtp = async (key: string) => {
	if (!(await redisClient.del(key))) {
		throw invalidOtpError();
	}
};

const assertUserCanAccess = (user: {
	status: UserStatus;
	isDeleted: boolean;
}) => {
	if (user.status === UserStatus.BLOCKED) {
		throw new AppError(httpStatus.FORBIDDEN, "User is blocked");
	}

	if (user.isDeleted || user.status === UserStatus.DELETED) {
		throw new AppError(httpStatus.FORBIDDEN, "User is deleted");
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

const assertEmailNotRegistered = async (email: string) => {
	const existingUser = await prisma.user.findUnique({
		where: { email },
	});

	if (existingUser) {
		throw new AppError(
			httpStatus.CONFLICT,
			"User with this email already exists",
		);
	}
};

// step 1: nothing is written to the database until the email is verified
const registerPatient = async (payload: IRegisterPatientPayload) => {
	// the request body is validated with zod in the route
	const { name, password } = payload;
	const email = normalizeEmail(payload.email);

	await assertEmailNotRegistered(email);
	await startCooldown(registrationCooldownKey(email));

	const pendingPatient: IPendingPatient = {
		name,
		email,
		passwordHash: await hashPassword(password),
		contactNumber: payload.patient?.contactNumber,
	};
	const otp = generateOtp();

	await redisClient.set(
		registrationDataKey(email),
		JSON.stringify(pendingPatient),
		{ expiration: { type: "EX", value: OTP_TTL_SECONDS } },
	);
	await storeOtp(
		registrationOtpKey(email),
		registrationAttemptsKey(email),
		otp,
	);

	try {
		await sendTemplateMail(
			email,
			"Verify your MediNexus email",
			"registration-user-otp",
			{ name, email, otp, expiresInMinutes: OTP_TTL_SECONDS / 60 },
		);
	} catch (error) {
		console.error("Failed to send registration OTP", error);
		// the user got nothing, so let them retry straight away
		await redisClient.del(registrationCooldownKey(email));

		throw new AppError(
			httpStatus.BAD_GATEWAY,
			"Could not send the verification email. Please try again",
		);
	}

	return { email, expiresInSeconds: OTP_TTL_SECONDS };
};

// step 2: the OTP proves ownership of the email, so the account is created
const verifyEmail = async (payload: IVerifyEmailPayload) => {
	const email = normalizeEmail(payload.email);

	await assertOtpMatches(
		registrationOtpKey(email),
		registrationAttemptsKey(email),
		payload.otp,
	);

	const storedData = await redisClient.get(registrationDataKey(email));

	if (!storedData) {
		throw new AppError(
			httpStatus.BAD_REQUEST,
			"Registration expired. Please register again",
		);
	}

	await consumeOtp(registrationOtpKey(email));

	const pendingPatient = JSON.parse(String(storedData)) as IPendingPatient;

	// a google login may have created the account in the meantime
	await assertEmailNotRegistered(email);

	const createdUser = await prisma.user.create({
		data: {
			name: pendingPatient.name,
			email,
			password: pendingPatient.passwordHash,
			role: Role.PATIENT,
			status: UserStatus.ACTIVE,
			emailVerified: true,
			patient: {
				create: {
					name: pendingPatient.name,
					email,
					contactNumber: pendingPatient.contactNumber,
				},
			},
		},
		omit: { password: true },
		include: { patient: true },
	});

	await redisClient.del([
		registrationDataKey(email),
		registrationAttemptsKey(email),
		registrationCooldownKey(email),
	]);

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
		throw new AppError(httpStatus.UNAUTHORIZED, "Invalid email or password");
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
		throw new AppError(httpStatus.NOT_FOUND, "User not found");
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
		throw new AppError(httpStatus.UNAUTHORIZED, "Invalid refresh token");
	}

	const data = verifiedRefreshToken.data as JwtPayload;

	const user = await prisma.user.findUnique({
		where: { id: data.userId },
	});

	if (!user || user.isDeleted || user.status !== UserStatus.ACTIVE) {
		throw new AppError(
			httpStatus.UNAUTHORIZED,
			"User is inactive or not found",
		);
	}

	if (await isIssuedBeforePasswordChange(user.id, data.iat)) {
		throw new AppError(
			httpStatus.UNAUTHORIZED,
			"Session expired. Please log in again",
		);
	}

	return createAuthTokens(user);
};

// google login--
const googleLogin = async (payload: IGoogleLoginPayload) => {
	// without a client id the token audience would not be checked
	if (!config.google_client_id) {
		throw new AppError(
			httpStatus.SERVICE_UNAVAILABLE,
			"Google login is not configured",
		);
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
	}

	if (!googleIdTokenPayload) {
		throw new AppError(
			httpStatus.UNAUTHORIZED,
			"Invalid or Expired Google Id Token",
		);
	}

	if (!googleIdTokenPayload.email) {
		throw new AppError(httpStatus.BAD_REQUEST, "Google Email not found");
	}

	if (!googleIdTokenPayload.email_verified) {
		throw new AppError(httpStatus.FORBIDDEN, "Google email is not verified");
	}

	if (!googleIdTokenPayload.name) {
		throw new AppError(httpStatus.BAD_REQUEST, "Google user name not found");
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
		throw new AppError(
			httpStatus.FORBIDDEN,
			"Google login is only available for patients",
		);
	}

	assertUserCanAccess(user);

	if (user.googleId && user.googleId !== googleId) {
		throw new AppError(
			httpStatus.CONFLICT,
			"This email is linked to a different Google account",
		);
	}

	if (!user.googleId) {
		// linking to an unverified password account would let whoever
		// registered it keep access, so the email must be proven first
		if (!user.emailVerified) {
			throw new AppError(
				httpStatus.FORBIDDEN,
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
	const email = normalizeEmail(payload.email);

	await startCooldown(otpCooldownKey(email));

	const user = await prisma.user.findUnique({
		where: { email },
	});

	// google-only accounts have no password to reset
	if (!user?.password || user.isDeleted || user.status !== UserStatus.ACTIVE) {
		return;
	}

	const otp = generateOtp();

	await storeOtp(otpKey(email), otpAttemptsKey(email), otp);

	try {
		await sendTemplateMail(
			user.email,
			"Your password reset OTP",
			"forgot-password",
			{ otp },
		);
	} catch (error) {
		// not rethrown, so the response doesn't reveal which emails are registered
		console.error("Failed to send password reset OTP", error);
	}
};

const resetPassword = async (payload: IResetPasswordPayload) => {
	const email = normalizeEmail(payload.email);

	await assertOtpMatches(otpKey(email), otpAttemptsKey(email), payload.otp);

	const user = await prisma.user.findUnique({
		where: { email },
	});

	if (!user) {
		throw invalidOtpError();
	}

	assertUserCanAccess(user);

	const hashedPassword = await hashPassword(payload.newPassword);

	await consumeOtp(otpKey(email));

	await prisma.user.update({
		where: { id: user.id },
		data: {
			password: hashedPassword,
			needPasswordChange: false,
			// receiving the OTP proves ownership of the email
			emailVerified: true,
		},
	});

	await markPasswordChanged(user.id);
	await redisClient.del(otpAttemptsKey(email));

	try {
		await sendTemplateMail(
			user.email,
			"Your password has been changed",
			"password-changed",
			{
				name: user.name,
				changedAt: new Date().toLocaleString("en-US", {
					timeZone: "Asia/Dhaka",
					dateStyle: "medium",
					timeStyle: "short",
				}),
			},
		);
	} catch (error) {
		// the password is already changed, so a mail failure must not fail the request
		console.error("Failed to send password changed email", error);
	}
};

export const AuthService = {
	registerPatient,
	verifyEmail,
	loginUser,
	getMe,
	refreshToken,
	googleLogin,
	forgotPassword,
	resetPassword,
};
