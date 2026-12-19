// Reports for Explore, the top creative navigation and the creative Studio pages (Design, Cinema, Sound,
// Motion landing and model overview). They follow the page_name + area + element convention of the
// other page reporters. Destinations are catalogue ids only; prompts, example copy and model labels never leave the browser.
import type { GameCard } from '../../../shared/game-contract';
import type { StudioDestination } from './creativeStudios';
import { gameFields } from './game/gameTracking';
import { embeddedView, modelFields, newTrackingId, optionId, send, slugField, type Fields } from './reporting';

type Click = Fields<'ui_click'>;
export type CreativePage = NonNullable<Click['page_name']>;
type CreativeArea = Extract<Click['area'], 'creative_nav' | 'explore_tabs' | 'explore_spotlight' | 'explore_featured' | 'explore_feed' | 'explore_collection' | 'capability_index' | 'studio_bar' | 'model_overview'>;
type Medium = NonNullable<Click['medium']>;
/** The primary navigation this build renders. Sent with navigation clicks and creative page views so the top bar and the sidebar can be compared. */
export const NAV_LAYOUT: NonNullable<Click['nav_layout']> = 'top';

/** What a click or view is about, as catalogue ids. Values that are not bounded slugs are left out. */
export type CreativeTarget = {
  studio?: string; scene?: string; model?: string | null; skill?: string; template?: string; community?: string | null;
  navTarget?: string; slide?: string; collection?: string; medium?: Medium | null; position?: number; inOverflow?: boolean;
  client?: Click['mcp_client']; expanded?: boolean; selected?: boolean;
};

export const destinationTarget = (destination: StudioDestination | null | undefined): CreativeTarget =>
  destination ? { studio: destination.studio.id, scene: destination.scene.id, model: destination.model } : {};

function targetFields(target: CreativeTarget) {
  return {
    ...slugField('studio_id', target.studio), ...slugField('scene_id', target.scene), ...modelFields(target.model),
    ...slugField('skill_id', target.skill), ...slugField('template_id', target.template), ...slugField('explore_community', target.community ?? undefined),
    ...slugField('nav_target', target.navTarget), ...slugField('slide_id', target.slide), ...slugField('collection_id', target.collection),
    ...(target.medium ? { medium: target.medium } : {}), ...(target.position === undefined ? {} : { position: target.position }),
    ...(target.inOverflow === undefined ? {} : { in_overflow: target.inOverflow }), ...(target.client ? { mcp_client: target.client } : {}),
    ...(target.expanded === undefined ? {} : { expanded: target.expanded }), ...(target.selected === undefined ? {} : { selected: target.selected }),
  };
}

export function reportCreativeClick(page: CreativePage, area: CreativeArea, element: Click['element'], target: CreativeTarget = {}) {
  send('ui_click', { page_name: page, area, element, ...(area === 'creative_nav' ? { nav_layout: NAV_LAYOUT } : {}), ...targetFields(target) });
}

type ViewPage = Extract<CreativePage, 'explore' | 'creative_studio' | 'model_overview'>;
export function reportCreativePageView(page: ViewPage, hasProject: boolean, target: CreativeTarget & { landing?: boolean } = {}) {
  const { studio, scene, model, community, medium, landing } = target;
  send('page_view', { page_name: page, view_id: newTrackingId(), embedded: embeddedView(), has_project: hasProject,
    ...(studio === 'game' ? { product_surface: 'opengame' as const } : {}),
    ...slugField('studio_id', studio), ...slugField('scene_id', scene), ...modelFields(model),
    ...slugField('explore_community', community ?? undefined), ...(medium ? { medium } : {}), ...(landing === undefined ? {} : { landing }), nav_layout: NAV_LAYOUT });
}



export function reportExploreCollectionBannerView(collectionId: string) {
  send('surface_view', {
    page_name: 'explore',
    area: 'explore_collection',
    element: 'banner',
    ...slugField('collection_id', collectionId),
    ...slugField('hub_id', collectionId),
  });
}

// ---------- Model hub ----------
type HubArea = Extract<Click['area'], `hub_${string}`>;
/** A model hub click. Video titles, creators and search text never become fields; a scene filter is sent as a stable id. */
export function reportHubClick(hub: string, area: HubArea, element: Click['element'],
  fields: {
    video?: string; template?: string; position?: number; model?: string; signedIn?: boolean; filter?: string;
    action?: Click['template_action']; hookId?: Click['hook_id']; entryId?: string;
    campaignId?: Click['campaign_id']; promptEdited?: boolean; copyStatus?: Click['copy_status'];
    interactionMethod?: Click['interaction_method']; collection?: string; game?: GameCard | null;
  } = {}) {
  const { video, template, position, model, signedIn, filter, action, hookId, entryId, campaignId, promptEdited, copyStatus, interactionMethod, collection, game } = fields;
  const filterId = filter === undefined ? {} : optionId(filter);
  send('ui_click', { page_name: 'model_hub', area, element, ...slugField('hub_id', hub), ...slugField('collection_id', collection), ...slugField('hub_video_id', video), ...slugField('template_id', template), ...modelFields(model),
    ...(game ? gameFields(game) : {}),
    ...(position === undefined ? {} : { position }), ...(signedIn === undefined ? {} : { signed_in: signedIn }), ...filterId, ...(action ? { template_action: action } : {}),
    ...(hookId ? { hook_id: hookId } : {}), ...(entryId ? { entry_id: entryId } : {}), ...(campaignId ? { campaign_id: campaignId } : {}),
    ...(promptEdited === undefined ? {} : { prompt_edited: promptEdited }), ...(copyStatus ? { copy_status: copyStatus } : {}),
    ...(interactionMethod ? { interaction_method: interactionMethod } : {}) });
}
export function reportHubHeaderBannerView(
  hub: string,
  fields: { hookId: NonNullable<Fields<'surface_view'>['hook_id']>; campaignId?: Fields<'surface_view'>['campaign_id']; entryId: string; signedIn: boolean },
) {
  send('surface_view', {
    page_name: 'model_hub',
    area: 'hub_header',
    element: 'banner',
    ...slugField('hub_id', hub),
    hook_id: fields.hookId,
    ...(fields.campaignId ? { campaign_id: fields.campaignId } : {}),
    entry_id: fields.entryId,
    signed_in: fields.signedIn,
  });
}
export function reportHubCardImpression(hub: string, template: string, position: number, signedIn: boolean, filter?: string) {
  const filterId = filter === undefined ? {} : optionId(filter);
  send('surface_view', {
    page_name: 'model_hub',
    area: 'hub_videos',
    element: 'card',
    ...slugField('hub_id', hub),
    ...slugField('template_id', template),
    position,
    signed_in: signedIn,
    ...filterId,
  });
}
export function reportHubPageView(hub: string, hasProject: boolean, signedIn: boolean) {
  send('page_view', { page_name: 'model_hub', view_id: newTrackingId(), embedded: embeddedView(), has_project: hasProject, ...slugField('hub_id', hub), signed_in: signedIn });
}
