// @earshot/crm/twenty (Phase 6 spec WP4; docs/adr/0042): Twenty, the reference adapter. Its
// adapter in each idempotency mode, its column of §4.3's table and its requests, the marker field
// connecting sets up, its error mapping, and the values it converts. Worker-safe: no Node APIs
// and no testing code, since the edge Worker imports it.
export {
  changesQuery,
  TWENTY_ADAPTER,
  type TwentyAdapterOptions,
  twentyAdapter,
  twentyColumn,
  twentySpecs,
} from "./adapter";
export {
  METADATA_QUERY,
  parseMetadata,
  type TwentyField,
  type TwentyObjectMetadata,
} from "./api";
export {
  isDuplicateEntry,
  isMissingReference,
  isPrimaryKeyTaken,
  TWENTY_CRM_NAME,
  type TwentyAnswer,
  twentyCodeOf,
  twentyErrorOf,
  twentyFieldOf,
  twentyGraphqlError,
} from "./errors";
export {
  isTwentyObject,
  TWENTY_ASSOCIATIONS,
  TWENTY_CHANGES_OVERLAP_MS,
  TWENTY_CHANGES_PAGE,
  TWENTY_COMPANY_LINK,
  TWENTY_DEFAULT_IDEMPOTENCY,
  TWENTY_MARKER_FIELD,
  TWENTY_MAX_BATCH,
  TWENTY_MAX_PAGE,
  TWENTY_NAMES,
  TWENTY_TARGET_FIELDS,
  TWENTY_TARGETS,
  type TwentyIdempotency,
  type TwentyObject,
  twentyCapabilities,
} from "./schema";
export { ensureTwentyMarkerFields, type MarkerFields } from "./setup";
export {
  amountOf,
  dayOf,
  emailOf,
  noteTitle,
  personNameOf,
  phoneOf,
  TWENTY_CURRENCY,
  twentyAmount,
  twentyCloseDate,
  twentyRecordId,
} from "./values";
