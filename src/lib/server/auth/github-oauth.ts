import { env } from '$env/dynamic/private';

/**
 * `auth.ts` registers the GitHub provider only when both credentials exist, so
 * anything that offers the button must ask this instead of reading the env.
 */
export function isGithubOAuthConfigured(): boolean {
	return Boolean(env.GITHUB_CLIENT_ID?.trim() && env.GITHUB_CLIENT_SECRET?.trim());
}
