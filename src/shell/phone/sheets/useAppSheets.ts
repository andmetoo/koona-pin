import { useEffect, useRef } from "react";
import type { AppState } from "../../../app/appState";
import { openRequests } from "../../../services/openRequests";
import type { SheetEntry, Sheets } from "./useSheets";

/**
 * The app's own ways into the phone's sheets (NP-072b): the editor (`app.editing`, set by an Edit
 * anywhere) is the edit sheet, and closing that sheet closes the editor; "New link" (`app.surface`
 * "add", which shared code opens) is the newLink sheet.
 */
export function useAppSheets(app: AppState, sheets: Sheets, entries: SheetEntry[]) {
  const { editing, closeEditor, surface, setSurface, listOpen, list } = app;
  const editOpen = entries.some((e) => e.kind === "edit" && !e.leaving);
  const was = useRef({ editing: null as number | null, editOpen: false });
  const listSheet = entries.find((e) => e.kind === "listImport" && !e.leaving);
  const listSheetOpen = !!listSheet;
  const wasList = useRef({ id: 0, sheetOpen: false });

  useEffect(() => {
    const before = was.current;
    const editingId = editing?.id ?? null;
    if (editingId !== null && editingId !== before.editing && !editOpen) sheets.open({ kind: "edit", props: {} });
    else if (editingId === null && editOpen) sheets.close(entries.find((e) => e.kind === "edit" && !e.leaving)?.id);
    else if (before.editOpen && !editOpen && editingId !== null) closeEditor();
    was.current = { editing: editingId, editOpen: editingId !== null && editingId !== before.editing ? true : editOpen };
  }, [editing, editOpen, sheets, entries, closeEditor]);

  useEffect(() => {
    const before = wasList.current;
    const currentId = listOpen && list.request ? list.id : 0;
    if (currentId !== 0 && currentId !== before.id) {
      if (listSheet) sheets.close(listSheet.id);
      sheets.open({ kind: "listImport", props: { request: list.request!, requestId: currentId } });
    } else if (currentId === 0 && listSheetOpen) {
      sheets.close(listSheet.id);
    } else if (before.sheetOpen && !listSheetOpen && currentId !== 0 && !openRequests.busy()) {
      openRequests.done();
    }
    wasList.current = {
      id: currentId,
      sheetOpen: currentId !== 0 && currentId !== before.id ? true : listSheetOpen,
    };
  }, [listOpen, list.id, list.request, listSheet, listSheetOpen, sheets]);

  useEffect(() => {
    if (surface !== "add") return;
    setSurface(null);
    sheets.open({ kind: "newLink", props: {} });
  }, [surface, setSurface, sheets]);

  useEffect(() => {
    if (surface !== "thanks") return;
    setSurface(null);
    sheets.open({ kind: "thanks", props: {} });
  }, [surface, setSurface, sheets]);
}
