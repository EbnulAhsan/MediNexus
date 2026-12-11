import z from "zod";

const passwordSchema = z
	.string()
	.min(8, "Password must be at least 8 characters")
	.max(32, "Password must be at most 32 characters")
	.regex(/[A-Z]/, "Password must contain at least one uppercase letter")
	.regex(/[a-z]/, "Password must contain at least one lowercase letter")
	.regex(/[0-9]/, "Password must contain at least one number");

const otpSchema = z.string().regex(/^\d{6}$/, "OTP must be 6 digits");

const PatientRegistrationZodSchema = z.object({
	name: z
		.string("Name is required")
		.trim()
		.min(5, "Name must be at least 5 characters")
		.max(15, "Name must be at most 15 characters"),
	email: z.email(),
	password: passwordSchema,
	patient: z
		.object({
			contactNumber: z.string().optional(),
		})
		.optional(),
});

// password rules apply when a password is chosen, not when it is checked
const LoginZodSchema = z.object({
	email: z.email(),
	password: z.string().min(1, "Password is required"),
});

const VerifyEmailZodSchema = z.object({
	email: z.email(),
	otp: otpSchema,
});

const GoogleLoginZodSchema = z.object({
	idToken: z.string().min(1, "idToken is required"),
});

const ForgotPasswordZodSchema = z.object({
	email: z.email(),
});

const ResetPasswordZodSchema = z.object({
	email: z.email(),
	newPassword: passwordSchema,
	otp: otpSchema,
});

export const UserValidation = {
	PatientRegistrationZodSchema,
	VerifyEmailZodSchema,
	LoginZodSchema,
	GoogleLoginZodSchema,
	ForgotPasswordZodSchema,
	ResetPasswordZodSchema,
};
