import { m } from '$lib/paraglide/messages';
import type { LayoutServerLoad } from './$types';

/**
 * `/admin/settings` is itself the section list, so it has nothing to go back
 * to. Once a section is open the list pane is gone below 840px, and the
 * header's default "visit site" action is the only thing in that slot — which
 * leaves no way back on a narrow screen. Declaring the action here covers all
 * eight sections at once, the same contract the other collection sections
 * declare on their record routes.
 */
export const load: LayoutServerLoad = async ({ url }) => {
	const onSection = url.pathname.replace(/\/+$/, '') !== '/admin/settings';

	return {
		headerTitle: m.admin_settings_title(),
		headerActions: onSection
			? [
					{
						label: m.admin_common_back_to_list(),
						iconName: 'arrow-left',
						variant: 'ghost',
						href: '/admin/settings'
					}
				]
			: undefined
	};
};
