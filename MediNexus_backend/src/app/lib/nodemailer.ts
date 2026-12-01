import config from "../config";
import nodemailer from "nodemailer";

export const transporter = nodemailer.createTransport({
    service: "gmail",
    auth: {
        user: config.smtp_user,
        pass: config.smtp_password
    }
})