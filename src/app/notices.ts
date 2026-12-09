import { type Dispatch, type SetStateAction, useCallback, useEffect, useRef, useState } from "react";
import type { TFunction } from "i18next";
import { api } from "../services/api";
import { describeError } from "../services/errors";
import { undoNotice } from "../services/undo";

/**
 * `undo` turns the notice into «… · Отменить Ctrl Z» for 8 seconds (frame 12);
 * `retry` adds «Повторить» to an alert (frame 20); `long` keeps a plain notice
 * 8 seconds with a close button (frame 21); `show` is «Показать» after an
 * export, 8 seconds (frame 29). `icon`: the glyph the phone's snackbar shows instead of its
 * check (a move to the trash); the desktop shows none.
 */
export type Notice = { text: string; alert: boolean; undo?: () => void; retry?: () => void; long?: boolean; show?: () => void; glass?: boolean; icon?: "trash" } | null;

export const NOTICE_MS = 3000;
export const UNDO_MS = 8000;

/** How long a notice stays before it goes by itself; an alert stays until it is closed (null). */
export function noticeDuration(notice: NonNullable<Notice>): number | null {
  if (notice.alert) return null;
  return notice.undo || notice.long ? UNDO_MS : NOTICE_MS;
}

/** How long a notice stays, null: until it is closed. */
export type NoticeTiming = (notice: NonNullable<Notice>) => number | null;

/**
 * The one notice at the bottom of the window (frames 12, 20, 21, 29). `timing` says how long one
 * stays; the phone's snackbar keeps its own time (5 s, paused while touched), passes `() => null`,
 * and sets `external: true` so notices and screen-reader announcements never re-render the shell.
 */
export function useNotices(timing: NoticeTiming = noticeDuration, { external = false } = {}) {
  const [noticeState, setNoticeState] = useState<Notice>(null);
  const [announcementState, setAnnouncementState] = useState("");
  const noticeRef = useRef<Notice>(null);
  const announcementRef = useRef("");
  const noticeListeners = useRef(new Set<() => void>());
  const announcementListeners = useRef(new Set<() => void>());
  const timerRef = useRef(0);
  const aliveRef = useRef(true);
  const externalRef = useRef(external);
  externalRef.current = external;
  const timingRef = useRef(timing);
  timingRef.current = timing;

  const setNotice = useCallback<Dispatch<SetStateAction<Notice>>>((next) => {
    const resolved = typeof next === "function" ? next(noticeRef.current) : next;
    if (resolved === noticeRef.current) return;
    window.clearTimeout(timerRef.current);
    timerRef.current = 0;
    noticeRef.current = resolved;
    if (resolved && aliveRef.current) {
      const ms = timingRef.current(resolved);
      if (ms !== null) {
        timerRef.current = window.setTimeout(() => {
          timerRef.current = 0;
          setNotice((now) => (now === resolved ? null : now));
        }, ms);
      }
    }
    if (externalRef.current) {
      for (const listener of noticeListeners.current) listener();
    } else {
      setNoticeState(resolved);
    }
  }, []);

  const say = useCallback((text: string, alert = false, undo?: () => void) => setNotice({ text, alert, undo }), [setNotice]);
  const sayAlert = useCallback((text: string) => setNotice({ text, alert: true }), [setNotice]);
  const sayRef = useRef(say);
  sayRef.current = say;

  const setAnnouncement = useCallback<Dispatch<SetStateAction<string>>>((next) => {
    const resolved = typeof next === "function" ? next(announcementRef.current) : next;
    if (resolved === announcementRef.current) return;
    announcementRef.current = resolved;
    if (externalRef.current) {
      for (const listener of announcementListeners.current) listener();
    } else {
      setAnnouncementState(resolved);
    }
  }, []);

  const getNotice = useCallback(() => noticeRef.current, []);
  const subscribeNotice = useCallback((listener: () => void) => {
    noticeListeners.current.add(listener);
    return () => void noticeListeners.current.delete(listener);
  }, []);
  const getAnnouncement = useCallback(() => announcementRef.current, []);
  const subscribeAnnouncement = useCallback((listener: () => void) => {
    announcementListeners.current.add(listener);
    return () => void announcementListeners.current.delete(listener);
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    const shown = noticeRef.current;
    if (shown && !timerRef.current) {
      const ms = timingRef.current(shown);
      if (ms !== null) {
        timerRef.current = window.setTimeout(() => {
          timerRef.current = 0;
          setNotice((now) => (now === shown ? null : now));
        }, ms);
      }
    }
    return () => {
      aliveRef.current = false;
      window.clearTimeout(timerRef.current);
      timerRef.current = 0;
    };
  }, [setNotice]);

  return {
    notice: noticeState,
    setNotice,
    say,
    sayAlert,
    sayRef,
    announcement: announcementState,
    setAnnouncement,
    getNotice,
    subscribeNotice,
    getAnnouncement,
    subscribeAnnouncement,
  };
}

export type Notices = ReturnType<typeof useNotices>;

/**
 * Ctrl Z takes back the last command, «Отменить» in a notice its own
 * (NP-024). What was changed since is not overwritten: the notice says why.
 * `undone` hears which bookmarks came back, so an editor open on one of them closes.
 */
export function useUndo(t: TFunction, { say, setNotice }: Pick<Notices, "say" | "setNotice">, undone: (ids: number[]) => void) {
  const busyRef = useRef(false);
  const undo = (command?: number) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setNotice(null);
    void api
      .undo(command)
      .then(
        (result) => {
          if (result.outcome === "undone") undone(result.bookmarks.map((b) => b.id));
          const { text, alert } = undoNotice(t, result);
          say(text, alert);
        },
        (err) => say(describeError(err), true),
      )
      .finally(() => {
        busyRef.current = false;
      });
  };
  const undoRef = useRef(undo);
  undoRef.current = undo;
  /** «Отменить» for a notice, when the command changed anything. */
  const undoing = useCallback((command: number | null) => (command === null ? undefined : () => undoRef.current(command)), []);
  return { undo, undoRef, undoing };
}
