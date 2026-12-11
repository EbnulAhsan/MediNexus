import { redisClient } from "../lib/redis";

const passwordChangedKey = (userId: string) => `password-changed-at:${userId}`;

export const markPasswordChanged = async (userId: string) => {
	await redisClient.set(
		passwordChangedKey(userId),
		Math.floor(Date.now() / 1000).toString(),
	);
};

// tokens issued before the last password reset must not be accepted
export const isIssuedBeforePasswordChange = async (
	userId: string,
	issuedAt = 0,
) => {
	const changedAt = await redisClient.get(passwordChangedKey(userId));

	return Boolean(changedAt) && issuedAt < Number(changedAt);
};
