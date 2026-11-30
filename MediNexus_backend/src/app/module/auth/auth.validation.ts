import z from "zod";

const passwordSchema = z
	.string()
	.min(8, "Password must be at least 8 characters")
	.max(32, "Password must be at most 32 characters")
	.regex(/[A-Z]/, "Password must contain at least one uppercase letter")
	.regex(/[a-z]/, "Password must contain at least one lowercase letter")
	.regex(/[0-9]/, "Password must contain at least one number");

const PatientRegistrationZodSchema = z.object({
	name: z.string("not a string ").min(5).max(15),
	email: z.email(),
	password: passwordSchema,
	patient: z
		.object({
			contactNumber: z.string().optional(),
		})
		.optional(),
});

const LoginZodSchema = z.object({
	email: z.email(),
	password: passwordSchema,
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
	otp: z.string().regex(/^\d{6}$/, "OTP must be 6 digits"),
});

export const UserValidation = {
	PatientRegistrationZodSchema,
	LoginZodSchema,
	GoogleLoginZodSchema,
	ForgotPasswordZodSchema,
	ResetPasswordZodSchema,
};
