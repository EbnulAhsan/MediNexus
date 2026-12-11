import path from "node:path";
import dotenv from "dotenv";

dotenv.config({ path: path.join(process.cwd(), ".env") });

const requireEnv = (name: string): string => {
	const value = process.env[name];
	if (!value) {
		throw new Error(`Missing required environment variable: ${name}`);
	}
	return value;
};

export default {
	node_env: process.env.NODE_ENV,

	port: Number(process.env.PORT) || 5000,

	database_url: requireEnv("DATABASE_URL"),

	frontend_url: process.env.FRONTEND_URL,

	bcrypt_salt_rounds: Number(process.env.BCRYPT_SALT_ROUNDS) || 10,

	jwt_access_secret: requireEnv("JWT_ACCESS_SECRET"),

	jwt_refresh_secret: requireEnv("JWT_REFRESH_SECRET"),

	jwt_access_expires_in: requireEnv("JWT_ACCESS_EXPIRES_IN"),

	jwt_refresh_expires_in: requireEnv("JWT_REFRESH_EXPIRES_IN"),

	google_client_id: process.env.GOOGLE_CLIENT_ID,

	super_admin_name: process.env.SUPER_ADMIN_NAME,

	super_admin_email: process.env.SUPER_ADMIN_EMAIL?.trim().toLowerCase(),

	super_admin_password: process.env.SUPER_ADMIN_PASSWORD,

	tester_admin_name: process.env.TESTER_ADMIN_NAME,

	tester_admin_email: process.env.TESTER_ADMIN_EMAIL?.trim().toLowerCase(),

	tester_admin_password: process.env.TESTER_ADMIN_PASSWORD,

	tester_doctor_name: process.env.TESTER_DOCTOR_NAME,

	tester_doctor_email: process.env.TESTER_DOCTOR_EMAIL?.trim().toLowerCase(),

	tester_doctor_password: process.env.TESTER_DOCTOR_PASSWORD,

	redis_user: process.env.REDIS_USER,
	redis_password: process.env.REDIS_PASSWORD,
	redis_host: requireEnv("REDIS_HOST"),
	redis_port: requireEnv("REDIS_PORT"),

	smtp_user: requireEnv("SMTP_USER"),
	smtp_password: requireEnv("SMTP_PASSWORD"),
	email_sender: requireEnv("EMAIL_SENDER"),
};
