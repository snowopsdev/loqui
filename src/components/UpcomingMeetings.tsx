import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Calendar, ExternalLink, Loader2, Mic, Monitor, Video } from "./icons";
import { Button } from "./ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import PersonAvatar from "./ui/PersonAvatar";
import EmptyStateCard from "./ui/EmptyStateCard";
import { cn } from "./lib/utils";
import type { CalendarAttendee, CalendarEvent } from "../types/calendar";
import { parseAttendees } from "../utils/calendarAttendees";
import { useSystemAudioPermission } from "../hooks/useSystemAudioPermission";
import { canManageSystemAudioInApp } from "../utils/systemAudioAccess";
import { nextUpcomingEvent, startMeetingNotes } from "../lib/upcomingEvents";
import { getMeetingJoinUrl, openJoinUrl } from "../helpers/meetingJoinUrl";
import { useNow } from "../hooks/useNow";
import { groupEventsByDay, isEventLive, type DayGroup } from "../utils/upcomingEventGroups";

interface UpcomingMeetingsProps {
  events: CalendarEvent[];
  isLoading: boolean;
  isConnected: boolean;
  onConnectCalendar: () => void;
}

function formatTimeRange(locale: string, startTime: string, endTime: string): string {
  const format = (value: string) =>
    new Date(value).toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  return `${format(startTime)} – ${format(endTime)}`;
}

// Avatars shown before the "+N" overflow pill.
const MAX_STACKED_AVATARS = 2;

const ATTENDEE_COUNT_PILL_CLASS =
  "flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-surface-3 px-0.5 text-micro font-medium tabular-nums text-muted-foreground ring-1 ring-background";

const RSVP_DOT: Record<string, string> = {
  accepted: "bg-green-500",
  declined: "bg-red-400",
  tentative: "bg-warning",
};

function AttendeePopover({
  event,
  attendees,
  timeRange,
  joinUrl,
}: {
  event: CalendarEvent;
  attendees: CalendarAttendee[];
  timeRange: string;
  joinUrl: string | null;
}) {
  const { t } = useTranslation();

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          aria-label={`${attendees.length} ${t("notes.participants.attendees")}`}
          className="flex shrink-0 items-center -space-x-1 rounded-full outline-none transition-colors duration-(--motion-fast) hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring"
        >
          {attendees.slice(0, MAX_STACKED_AVATARS).map((a) => (
            <PersonAvatar
              key={a.email}
              email={a.email}
              displayName={a.displayName}
              size={18}
              className="ring-1 ring-background"
            />
          ))}
          {attendees.length > MAX_STACKED_AVATARS && (
            <span className={ATTENDEE_COUNT_PILL_CLASS}>
              +{attendees.length - MAX_STACKED_AVATARS}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-0">
        <div className="border-b border-border/70 px-3 py-2.5">
          <p dir="auto" className="text-xs font-medium leading-snug text-foreground">
            {event.summary || t("upcoming.untitledEvent")}
          </p>
          <p className="mt-0.5 text-caption tabular-nums text-muted-foreground">{timeRange}</p>
        </div>
        <div className="max-h-56 overflow-y-auto p-1">
          {attendees.map((a) => (
            <div key={a.email} className="flex items-center gap-2 rounded-md px-2 py-1.5">
              <PersonAvatar email={a.email} displayName={a.displayName} />
              <div className="min-w-0 flex-1">
                <p dir="auto" className="truncate text-xs text-foreground/80">
                  {a.displayName || a.email.split("@")[0]}
                  {a.self && (
                    <span className="ms-1 text-muted-foreground">{t("notes.participants.me")}</span>
                  )}
                </p>
                <p dir="ltr" className="truncate text-caption text-muted-foreground">
                  {a.email}
                </p>
              </div>
              <span
                className={cn(
                  "h-1.5 w-1.5 shrink-0 rounded-full",
                  RSVP_DOT[a.responseStatus ?? ""] ?? "bg-muted-foreground/25"
                )}
              />
            </div>
          ))}
        </div>
        {joinUrl && (
          <div className="border-t border-border/70 p-1">
            <button
              onClick={() => openJoinUrl(joinUrl)}
              className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ExternalLink size={12} className="shrink-0" />
              {t("upcoming.openMeetingLink")}
            </button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

function EventRow({
  event,
  isNow,
  isNext,
}: {
  event: CalendarEvent;
  isNow: boolean;
  isNext: boolean;
}) {
  const { t, i18n } = useTranslation();
  const joinUrl = getMeetingJoinUrl(event);
  const attendees = useMemo(() => parseAttendees(event), [event]);
  const timeRange = formatTimeRange(i18n.language, event.start_time, event.end_time);

  const joinButton = (
    <Button
      size="sm"
      variant="ghost"
      onClick={() => startMeetingNotes(event)}
      className="pointer-events-auto h-7 bg-surface-3 hover:bg-surface-raised dark:bg-surface-2 dark:hover:bg-surface-3"
    >
      {joinUrl ? <Video size={12} /> : <Mic size={12} />}
      {joinUrl ? t("upcoming.joinAndTranscribe") : t("upcoming.takeNotes")}
    </Button>
  );

  return (
    <div className="group/event relative flex items-center gap-3 px-1 py-2">
      {attendees.length > 1 ? (
        <AttendeePopover
          event={event}
          attendees={attendees}
          timeRange={timeRange}
          joinUrl={joinUrl}
        />
      ) : event.attendees_count > 1 ? (
        <span className={ATTENDEE_COUNT_PILL_CLASS}>+{event.attendees_count - 1}</span>
      ) : null}
      <div className="min-w-0 flex-1">
        <p dir="auto" className="truncate text-sm font-medium leading-tight text-foreground">
          {event.summary || t("upcoming.untitledEvent")}
        </p>
        {isNow ? (
          <span className="mt-1 flex items-center gap-1.5">
            <span className="relative flex h-1.5 w-1.5">
              <span className="absolute inline-flex h-full w-full animate-pulse rounded-full bg-green-500 opacity-75" />
              <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-green-500" />
            </span>
            <span className="text-xs font-medium text-green-600 dark:text-green-400">
              {t("upcoming.now")}
            </span>
          </span>
        ) : (
          <p className="mt-0.5 truncate text-xs tabular-nums text-muted-foreground">{timeRange}</p>
        )}
      </div>
      {/* Always shown for the next or live meeting; other events reveal on hover or focus. */}
      {isNow || isNext ? (
        joinButton
      ) : (
        <span
          // Overlaid so the row keeps its full width until hovered; the scrim fades the
          // covered end of a long title out instead of slicing it.
          className="pointer-events-none absolute inset-y-0 end-0 flex items-center bg-linear-to-r from-transparent to-background to-[2rem] ps-8 pe-1 opacity-0 transition-opacity duration-(--motion-fast) motion-reduce:transition-none group-hover/event:opacity-100 has-[:focus-visible]:opacity-100 dark:to-surface-2"
        >
          {joinButton}
        </span>
      )}
    </div>
  );
}

function DayCard({
  group,
  isNowFn,
  nextEventId,
}: {
  group: DayGroup;
  isNowFn: (e: CalendarEvent) => boolean;
  nextEventId: string | null;
}) {
  const { t, i18n } = useTranslation();

  return (
    <div
      className={cn(
        "rounded-2xl border border-border/70 dark:border-white/10",
        !group.isToday && "overflow-clip"
      )}
    >
      <div
        className={cn(
          "flex items-center gap-1.5 rounded-t-[15px] px-2.5 py-2 text-caption font-medium",
          group.isToday
            ? "bg-foreground/8 font-semibold text-foreground dark:bg-white/10"
            : "bg-surface-3 text-foreground dark:bg-surface-2"
        )}
      >
        <Calendar size={12} className="shrink-0" />
        {group.isToday && <span>{t("upcoming.todayLabel")} ·</span>}
        <span>
          {group.date.toLocaleDateString(i18n.language, {
            weekday: "short",
            day: "numeric",
            month: "short",
          })}
        </span>
      </div>
      <div className="rounded-b-[15px] bg-background px-2 dark:bg-surface-2/60">
        {group.items.length === 0 ? (
          <p className="px-1 py-3 text-xs text-muted-foreground">{t("upcoming.noEventsToday")}</p>
        ) : (
          <div className="divide-y divide-border/60">
            {group.items.map((event) => (
              <EventRow
                key={event.id}
                event={event}
                isNow={isNowFn(event)}
                isNext={event.id === nextEventId}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default function UpcomingMeetings({
  events,
  isLoading,
  isConnected,
  onConnectCalendar,
}: UpcomingMeetingsProps) {
  const { t } = useTranslation();
  const systemAudio = useSystemAudioPermission();
  const needsSystemAudioGrant = !systemAudio.granted && canManageSystemAudioInApp(systemAudio);

  const now = useNow();
  const nextEventId = useMemo(
    () => nextUpcomingEvent(events, now)?.event.id ?? null,
    [events, now]
  );
  const groupedEvents = useMemo(() => groupEventsByDay(events, now), [events, now]);

  const isNowFn = (event: CalendarEvent) => isEventLive(event, now);

  return (
    <div>
      <p className="pt-2 pb-2.5 text-sm text-muted-foreground">{t("upcoming.title")}</p>

      {/* Loading state */}
      {isLoading && (
        <div className="flex items-center justify-center gap-2 py-6">
          <Loader2 size={14} className="animate-spin text-link" />
        </div>
      )}

      {/* Calendar not connected */}
      {!isLoading && !isConnected && (
        <div className="flex items-start gap-2 text-ui text-muted-foreground">
          <Calendar size={16} className="mt-0.5 shrink-0" aria-hidden />
          <div>
            <p>{t("upcoming.connectCalendarDescription")}</p>
            <button
              type="button"
              onClick={onConnectCalendar}
              className="mt-1 min-h-8 rounded text-start font-semibold text-(--margin-accent) hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            >
              {t("upcoming.connectCalendarButton")}
            </button>
          </div>
        </div>
      )}

      {/* Connected, nothing scheduled */}
      {!isLoading &&
        isConnected &&
        events.length === 0 &&
        (needsSystemAudioGrant ? (
          <EmptyStateCard
            className="px-4 py-8"
            icon={Monitor}
            description={t("upcoming.systemAudioRequired")}
          >
            <Button
              size="sm"
              variant="outline"
              onClick={() => systemAudio.request()}
              className="h-[30px] px-3.5"
            >
              {systemAudio.mode === "native"
                ? t("upcoming.openSettings")
                : t("onboarding.permissions.grantAccess")}
            </Button>
          </EmptyStateCard>
        ) : (
          <EmptyStateCard
            className="px-4 py-8"
            icon={Calendar}
            title={t("upcoming.noUpcomingEvents")}
            description={t("upcoming.moreCalendarsHint")}
          >
            <button
              onClick={onConnectCalendar}
              className="cursor-pointer text-xs text-link underline-offset-2 outline-none hover:underline focus-visible:underline focus-visible:ring-2 focus-visible:ring-ring"
            >
              {t("upcoming.connectHere")}
            </button>
          </EmptyStateCard>
        ))}

      {/* Day cards */}
      {!isLoading && isConnected && groupedEvents.length > 0 && (
        <div className="space-y-2.5">
          {groupedEvents.map((group) => (
            <DayCard key={group.key} group={group} isNowFn={isNowFn} nextEventId={nextEventId} />
          ))}
        </div>
      )}
    </div>
  );
}
