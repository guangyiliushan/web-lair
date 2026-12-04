import Panel from './collection-panel.svelte';
import PanelHeader from './collection-panel-header.svelte';
import PanelBody from './collection-panel-body.svelte';
import Search from './collection-search.svelte';
import CreateDialog from './collection-create-dialog.svelte';
import EmptyDetail from './collection-empty-detail.svelte';

export {
	Panel,
	PanelHeader,
	PanelBody,
	Search,
	CreateDialog,
	EmptyDetail,
	//
	Panel as CollectionPanel,
	PanelHeader as CollectionPanelHeader,
	PanelBody as CollectionPanelBody,
	Search as CollectionSearch,
	CreateDialog as CollectionCreateDialog,
	EmptyDetail as CollectionEmptyDetail
};

export type { CreateField, CreateFieldOption } from './fields';
