import config from "../config";

// No email provider is configured yet, so the OTP is only printed locally.
// Replace the body of sendPasswordResetOtp with a real mailer before deploying.
export const isOtpDeliveryAvailable = () => config.node_env === "development";

export const sendPasswordResetOtp = async (email: string, otp: string) => {
	console.log(`[DEV ONLY] Password reset OTP for ${email}: ${otp}`);
};
