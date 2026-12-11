import type { NextFunction, Request, Response } from "express";
import httpStatus from "http-status";
import { Prisma } from "../../generated/prisma/client";
import config from "../config";
import { AppError } from "../utils/AppError";

export const globalErrorHandler = (
	// biome-ignore lint/suspicious/noExplicitAny: errors from Express/Prisma/etc. have varied shapes
	err: any,
	_req: Request,
	res: Response,
	next: NextFunction,
) => {
	if (res.headersSent) {
		next(err);
		return;
	}

	const isDevelopment = config.node_env === "development";

	// express's body parser puts its own 4xx code in err.status
	let statusCode: number =
		err.statusCode || err.status || httpStatus.INTERNAL_SERVER_ERROR;
	let errorMessage: string = err.message || "Internal Server Error";

	if (err instanceof Prisma.PrismaClientValidationError) {
		statusCode = httpStatus.BAD_REQUEST;
		errorMessage = "You have provided incorrect field type or missing fields";
	} else if (err instanceof Prisma.PrismaClientKnownRequestError) {
		if (err.code === "P2002") {
			statusCode = httpStatus.CONFLICT;
			errorMessage = "Duplicate Key Error";
		} else if (err.code === "P2003") {
			statusCode = httpStatus.BAD_REQUEST;
			errorMessage = "Foreign key constraint failed";
		} else if (err.code === "P2025") {
			statusCode = httpStatus.NOT_FOUND;
			errorMessage =
				"An operation failed because it depends on one or more records that were required but not found.";
		}
	} else if (err instanceof Prisma.PrismaClientInitializationError) {
		statusCode = httpStatus.SERVICE_UNAVAILABLE;
		errorMessage = "Can't connect to the database server";
	} else if (err instanceof Prisma.PrismaClientUnknownRequestError) {
		errorMessage = "Error occurred during query execution";
	}

	if (isDevelopment || statusCode >= 500) {
		console.error("Error from Global Error Handler", err);
	}

	// messages of unexpected server errors may leak internals
	const isSafeToShow =
		isDevelopment || err instanceof AppError || statusCode < 500;

	res.status(statusCode).json({
		success: false,
		statusCode,
		name: isSafeToShow ? err.name || "Error" : "Internal Server Error",
		message: isSafeToShow ? errorMessage : "Internal Server Error",
		error: isDevelopment ? err : undefined,
		stack: isDevelopment ? err.stack : undefined,
	});
};
