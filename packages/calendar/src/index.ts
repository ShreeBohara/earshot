export {
  addressDomain,
  calendarAddress,
  companyDomain,
  domainName,
  withinDomain,
} from "./email";
export {
  CALENDAR_FETCH_TIMEOUT_MS,
  CALENDAR_MAX_BYTES,
  CALENDAR_MAX_REDIRECTS,
  type CalendarFetchError,
  type CalendarFetchOptions,
  type CalendarFetchResult,
  fetchCalendar,
} from "./fetch";
export { FREE_MAIL_DOMAINS, isFreeMail } from "./freemail";
export {
  type AddressCheck,
  type AddressRefusal,
  calendarHint,
  checkCalendarUrl,
  MAX_CALENDAR_ADDRESS,
  parseCalendarAddress,
} from "./guard";
export { looksLikeCalendar } from "./ics";
export {
  type AccountMatch,
  type MatchDirectory,
  type MatchedPerson,
  type MatchIndex,
  type MatchReason,
  type MeetingMatch,
  matchIndex,
  matchMeeting,
  type PersonKind,
} from "./match";
export {
  CALENDAR_AHEAD_MS,
  CALENDAR_MAX_CANCELLED,
  CALENDAR_MAX_EVENTS,
  CALENDAR_PAST_MS,
  CALENDAR_STEP_BYTES,
  type CalendarEvent,
  type CalendarParseError,
  type CalendarParseResult,
  type CalendarPerson,
  type CalendarStepResult,
  type CalendarWindow,
  type CalendarWindowText,
  calendarWindow,
  calendarWindowText,
  capCalendarEvents,
  firstUpcoming,
  parseCalendar,
  parseCalendarStep,
} from "./parse";
export { plainText } from "./text";
