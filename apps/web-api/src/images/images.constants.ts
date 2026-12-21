/**
 * Anonymous POST /v1/images (sign-up, onboarding, directory profile/team/rich-text).
 * The throttler tracks req.ip. The store is in-memory, so the limit is per pod.
 * ttl is seconds, matching @nestjs/throttler v3.
 */
export const ANONYMOUS_IMAGE_UPLOAD_LIMIT = 60;
export const ANONYMOUS_IMAGE_UPLOAD_TTL_SECONDS = 60;

/** Largest file accepted by anonymous POST /v1/images; multer rejects bigger bodies with 413 before buffering them all. */
export const ANONYMOUS_IMAGE_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
