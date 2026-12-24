import type { WorldProfile } from "../sdk/index.ts";
import type { OpeningDateNode } from "../adapters/web-projection.ts";
import type { Pack } from "../worlds/wsp/format.ts";
import type { OfflineStageScript } from "./offline-stage.ts";

/**
 * Everything the generic Web bridge needs to know about a concrete world.
 * The bridge itself (src/web/**) must never name characters, places or IPs;
 * a world supplies them through this descriptor from src/worlds.
 */
export interface WebWorld {
  openingArc?: import("./participation.ts").Arc;
  alignCast?:(pack:Pack)=>Pack;
  actorReference?:(pack:Pack,id:string,at:string,query?:string)=>string;
  openingLife?: import("../adapters/opening-life.ts").LifeOptions;
  /** Optional world-specific actor sprite alias resolver (e.g. genderbend extra setting). */
  spriteAlias?: (actorId: string, answers?: Readonly<Record<string, string>>) => string;
  /** WSP package id to load from the local world library, if installed. */
  locationAliases?: Readonly<Record<string, string>>;
  wspPackageId?: string;
  /** Offline (no API key) profile; must contain a `phone` plugin and the rule decision adapter. */
  offlineProfile(pack: Pack | null): WorldProfile;
  /** Opening calendar nodes, optionally derived from the installed WSP package. */
  openingDates(pack: Pack | null): readonly OpeningDateNode[];
  /** Fill world-specific defaults into raw opening answers. */
  fillOpeningDefaults(raw: Record<string, unknown>): Record<string, string>;
  /** Phone contacts granted automatically after opening confirmation. */
  initialContacts(answers: Record<string, unknown>, knownActors: readonly string[]): readonly string[];
  /** Actors using the expressive variant of the offline social rules. */
  expressiveActors(contacts: readonly string[]): readonly string[];
  /** Fallback labels for opening relation ids when the form does not provide one. */
  relationLabels?: Readonly<Record<string, string>>;
  /** Labels used for automatically created saves. */
  saveLabels: { initial: string; recovered: string };
  /** Authored offline hybrid stage replies. */
  offlineStage: OfflineStageScript;
  /** Optional world map payload for `/api/wsp/map`. */
  map?: { defaultDate: string; build(pack: Pack | null, cutoffDate: string): unknown };
}
