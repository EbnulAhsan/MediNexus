import config from "../config";
import { transporter } from "../lib/nodemailer";

const isSmtpConfigured = () =>
	Boolean(config.smtp_user && config.smtp_password);

// without SMTP credentials the OTP can only be printed, which is for local use
export const isOtpDeliveryAvailable = () =>
	isSmtpConfigured() || config.node_env === "development";

export const sendPasswordResetOtp = async (email: string, otp: string) => {
	if (!isSmtpConfigured()) {
		console.log(`[DEV ONLY] Password reset OTP for ${email}: ${otp}`);
		return;
	}

	try {
		await transporter.sendMail({
			from: `"MediNexus" <${config.smtp_user}>`,
			to: email,
			subject: "Your password reset OTP",
			text: `Your password reset OTP is ${otp}. It expires in 5 minutes. If you did not request this, you can ignore this email.`,
		});
	} catch (error) {
		// not rethrown: only existing accounts reach this point, so an error
		// response would reveal which emails are registered
		console.error("Failed to send password reset OTP", error);
	}
};
