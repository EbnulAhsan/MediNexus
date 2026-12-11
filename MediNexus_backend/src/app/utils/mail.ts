import path from "node:path";
import ejs from "ejs";
import config from "../config";
import { transporter } from "../lib/nodemailer";

export const sendTemplateMail = async (
	to: string,
	subject: string,
	template: string,
	data: ejs.Data,
) => {
	const templatePath = path.join(
		process.cwd(),
		"src/app/templates",
		`${template}.ejs`,
	);
	const html = await ejs.renderFile(templatePath, data);

	await transporter.sendMail({
		from: config.email_sender,
		to,
		subject,
		html,
	});
};
