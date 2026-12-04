import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockEnv = vi.hoisted(() => ({}) as Record<string, string>);
vi.mock('$env/dynamic/private', () => ({ env: mockEnv }));

import { isGithubOAuthConfigured } from './github-oauth';

beforeEach(() => {
	delete mockEnv.GITHUB_CLIENT_ID;
	delete mockEnv.GITHUB_CLIENT_SECRET;
});

describe('isGithubOAuthConfigured', () => {
	it('requires both credentials', () => {
		expect(isGithubOAuthConfigured()).toBe(false);

		mockEnv.GITHUB_CLIENT_ID = 'client-id';
		expect(isGithubOAuthConfigured()).toBe(false);

		mockEnv.GITHUB_CLIENT_SECRET = 'client-secret';
		expect(isGithubOAuthConfigured()).toBe(true);
	});

	it('treats a whitespace placeholder as unset', () => {
		mockEnv.GITHUB_CLIENT_ID = '   ';
		mockEnv.GITHUB_CLIENT_SECRET = 'client-secret';

		expect(isGithubOAuthConfigured()).toBe(false);
	});
});
