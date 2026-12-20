"use client";

import { Button } from "@earshot/ui/components/button";
import { Input } from "@earshot/ui/components/input";
import { type FormEvent, useId, useRef, useState } from "react";
import { CALENDAR_COPY, savedWords } from "@/lib/calendar/copy";
import type { CalendarResult } from "./calendar-api";

type Outcome =
  | { readonly kind: "saved"; readonly text: string }
  | { readonly kind: "address"; readonly text: string }
  | { readonly kind: "file"; readonly text: string };

/**
 * Settings → Calendar's "Add a calendar": a private calendar address, which the server reads once
 * before keeping it, so a bad one is refused with its reason and a good one names its first
 * meeting; or an .ics file, read once. The address is cleared once it's kept, and never shown
 * again.
 */
export function AddCalendar({
  onAdd,
  onUpload,
  onSaved,
}: {
  onAdd: (address: string) => Promise<CalendarResult>;
  onUpload: (file: File) => Promise<CalendarResult>;
  /** After a calendar is kept, to show it and its meetings. */
  onSaved?: () => void;
}) {
  const [address, setAddress] = useState("");
  const [pending, setPending] = useState<"address" | "file" | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const id = useId();
  const addressError = outcome?.kind === "address" ? outcome.text : null;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending !== null) return;
    if (address.trim() === "") {
      setOutcome({ kind: "address", text: "Paste your calendar’s private address first." });
      field.current?.focus();
      return;
    }
    setPending("address");
    setOutcome(null);
    const result = await onAdd(address);
    setPending(null);
    if (result.ok) {
      setAddress("");
      setOutcome({ kind: "saved", text: savedWords(result.saved, "Added") });
      onSaved?.();
    } else {
      setOutcome({ kind: "address", text: result.message });
      field.current?.focus();
    }
  }

  async function upload(chosen: File | undefined) {
    if (chosen === undefined || pending !== null) return;
    setPending("file");
    setOutcome(null);
    const result = await onUpload(chosen);
    setPending(null);
    if (file.current) file.current.value = "";
    if (result.ok) {
      setOutcome({ kind: "saved", text: savedWords(result.saved, "Uploaded") });
      onSaved?.();
    } else {
      setOutcome({ kind: "file", text: result.message });
    }
  }

  return (
    <div className="grid gap-6">
      <form noValidate onSubmit={submit} className="grid gap-2">
        <label htmlFor={`${id}-address`} className="font-medium text-sm">
          {CALENDAR_COPY.addressLabel}
        </label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            ref={field}
            id={`${id}-address`}
            name="address"
            type="text"
            inputMode="url"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="https://… or webcal://…"
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            aria-invalid={addressError !== null || undefined}
            aria-describedby={`${id}-help ${id}-kept${addressError !== null ? ` ${id}-error` : ""}`}
            className="h-10 min-w-0 flex-1 font-mono text-sm"
          />
          <Button
            type="submit"
            className="h-10 aria-disabled:opacity-50"
            aria-disabled={pending !== null || undefined}
          >
            {pending === "address" ? "Checking…" : "Add calendar"}
          </Button>
        </div>
        {addressError !== null && (
          <p id={`${id}-error`} role="alert" className="text-pretty text-destructive text-sm">
            {addressError}
          </p>
        )}
        <p id={`${id}-help`} className="max-w-prose text-pretty text-muted-foreground text-sm">
          {CALENDAR_COPY.addressHelp}
        </p>
        <p id={`${id}-kept`} className="max-w-prose text-pretty text-muted-foreground text-sm">
          {CALENDAR_COPY.addressKept}
        </p>
      </form>

      <div className="grid gap-2">
        <p id={`${id}-upload`} className="font-medium text-sm">
          {CALENDAR_COPY.uploadLabel}
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="outline"
            className="aria-disabled:opacity-50"
            aria-disabled={pending !== null || undefined}
            aria-describedby={`${id}-upload ${id}-upload-help`}
            onClick={() => {
              if (pending === null) file.current?.click();
            }}
          >
            {pending === "file" ? "Reading…" : "Choose an .ics file"}
          </Button>
          <input
            ref={file}
            type="file"
            accept=".ics,text/calendar"
            hidden
            data-testid="calendar-file"
            onChange={(event) => upload(event.target.files?.[0])}
          />
        </div>
        <p
          id={`${id}-upload-help`}
          className="max-w-prose text-pretty text-muted-foreground text-sm"
        >
          {CALENDAR_COPY.uploadHelp}
        </p>
        {outcome?.kind === "file" && (
          <p role="alert" className="text-pretty text-destructive text-sm">
            {outcome.text}
          </p>
        )}
      </div>

      <p role="status" className="min-h-5 text-pretty text-sm">
        {outcome?.kind === "saved" ? outcome.text : ""}
      </p>
    </div>
  );
}
