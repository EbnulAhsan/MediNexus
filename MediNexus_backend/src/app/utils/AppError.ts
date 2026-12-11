// an expected error: its message is safe to show to the client
export class AppError extends Error {
	constructor(
		public statusCode: number,
		message: string,
	) {
		super(message);
		this.name = "AppError";
	}
}
