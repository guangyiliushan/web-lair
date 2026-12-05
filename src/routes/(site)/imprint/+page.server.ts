import { error } from '@sveltejs/kit';
import { getOption } from '$lib/server/config/options-registry';
import type { PageServerLoad } from './$types';

/**
 * The imprint route is only offered when the owner enabled the imprint link.
 * It also carries the full operator profile (address, phone, register/VAT),
 * so the layout's footer projection is not enough here.
 */
export const load: PageServerLoad = async () => {
	const legal = await getOption('site.legal');
	if (!legal.enabled || !legal.links.imprint.enabled) {
		error(404, 'Not found');
	}
	return { legalPage: legal };
};
