import { NextFunction, Request, Response, Router } from "express";
import { Role } from "../../../generated/prisma/enums";
import { auth } from "../../middleware/checkAuth";
import { AuthController } from "./auth.controller";
import { UserValidation } from "./auth.validation";
import { catchAsync } from "../../utils/catchAsync";
import z from "zod";
import { validateRequest } from "../../middleware/validateRequest";

const router = Router();





router.post("/register",

	// (req: Request, _res: Response, next: NextFunction) => {

	// 	// try {

	// 	// 	const payload = req.body ?? {}

	// 	// 	const result = PatientValidation.PatientRegistrationZodSchema.safeParse(payload)

	// 	// 	if (!result.success) {
	// 	// 		console.log(result.error)
	// 	// 		console.log(result.error.issues)

	// 	// 		throw new Error(result.error.issues[0].message)
	// 	// 	}

	// 	// 	req.body = result.data


	// 	// 	next()

	// 	// } catch (error) {
	// 	// 	next(error)
	// 	// }


	// },


	validateRequest(UserValidation.PatientRegistrationZodSchema),
	AuthController.registerPatient);


router.post("/login",
	validateRequest(UserValidation.LoginZodSchema),
	AuthController.loginUser);

router.post("/google", AuthController.googleLogin);

router.get(
	"/me",
	auth(Role.ADMIN, Role.DOCTOR, Role.PATIENT, Role.SUPER_ADMIN),
	AuthController.getMe,
);
router.post("/refresh-token", AuthController.refreshToken);

router.post("/google", AuthController.googleLogin)


router.post("/forgot-password", AuthController.forgotPassword)

router.post("/reset-password", AuthController.resetPassword)


export const AuthRoutes = router;
