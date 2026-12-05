import { getOption } from '$lib/server/config/options-registry';
import { DEFAULT_SITE_LEGAL, type LegalOperator } from '$lib/utils/site-legal';

/**
 * The privacy page is the one public surface that shows the controller's
 * address, phone and register details. Load the full profile here instead of
 * putting it in every page's chrome payload.
 */
export const load = async (): Promise<{ operator: LegalOperator }> => {
	try {
		const legal = await getOption('site.legal');
		return { operator: legal.operator };
	} catch (error) {
		console.warn('[privacy] legal profile unavailable; using defaults', error);
		return { operator: DEFAULT_SITE_LEGAL.operator };
	}
};
