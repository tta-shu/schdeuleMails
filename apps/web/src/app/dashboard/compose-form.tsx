"use client";

import { useRef, useState } from "react";
import Icon from "../../components/icons";
import { apiBaseUrl } from "../../lib/api-url";

export type Sender = {
  id: string;
  email: string;
  displayName: string | null;
};

type Props = {
  senders: Sender[];
  onClose: () => void;
  onSenderCreated: (sender: Sender) => void;
  onScheduled: () => void;
};

function extractEmails(text: string): string[] {
  const found = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) ?? [];
  return [...new Set(found.map((email) => email.toLowerCase()))];
}

function defaultStartTime(): string {
  const date = new Date(Date.now() + 5 * 60_000);
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 16);
}

function tomorrowAt(hour: number): string {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  date.setHours(hour, 0, 0, 0);
  date.setMinutes(date.getMinutes() - date.getTimezoneOffset());
  return date.toISOString().slice(0, 16);
}

export default function ComposeForm({
  senders,
  onClose,
  onSenderCreated,
  onScheduled,
}: Props) {
  const [senderId, setSenderId] = useState(senders[0]?.id ?? "new");
  const [senderEmail, setSenderEmail] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [recipientText, setRecipientText] = useState("");
  const [recipientInput, setRecipientInput] = useState("");
  const [manualRecipients, setManualRecipients] = useState<string[]>([]);
  const [excludedRecipients, setExcludedRecipients] = useState<string[]>([]);
  const [uploadedFileName, setUploadedFileName] = useState("");
  const [startAt, setStartAt] = useState(defaultStartTime);
  const [delaySeconds, setDelaySeconds] = useState(2);
  const [hourlyLimit, setHourlyLimit] = useState(200);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduledMode, setScheduledMode] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const idempotencyKey = useRef<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const scheduledModeRef = useRef(false);
  const committedRecipients = [
    ...new Set([...extractEmails(recipientText), ...manualRecipients]),
  ].filter((email) => !excludedRecipients.includes(email));
  const recipients = [
    ...new Set([...committedRecipients, ...extractEmails(recipientInput)]),
  ];

  function addRecipientInput() {
    const enteredValue = recipientInput.trim();
    if (!enteredValue) {
      return;
    }

    const addedRecipients = extractEmails(enteredValue);
    const unparsedText = enteredValue
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "")
      .replace(/[\s,;]+/g, "");
    if (!addedRecipients.length || unparsedText) {
      setError(
        "Enter a complete email address, including its domain (for example name@example.com).",
      );
      return;
    }

    setManualRecipients((current) => [
      ...new Set([...current, ...addedRecipients]),
    ]);
    setExcludedRecipients((current) =>
      current.filter((email) => !addedRecipients.includes(email)),
    );
    setRecipientInput("");
    setError("");
  }

  function removeRecipient(email: string) {
    setExcludedRecipients((current) =>
      current.includes(email) ? current : [...current, email],
    );
    setManualRecipients((current) =>
      current.filter((recipient) => recipient !== email),
    );
  }

  function setScheduleMode(enabled: boolean) {
    scheduledModeRef.current = enabled;
    setScheduledMode(enabled);
  }

  async function handleFile(file: File | undefined) {
    if (!file) {
      return;
    }

    setError("");
    try {
      setRecipientText(await file.text());
      setRecipientInput("");
      setExcludedRecipients([]);
      setUploadedFileName(file.name);
    } catch {
      setError("Could not read that file.");
    }
  }

  function formatSelection(marker: string) {
    const field = bodyRef.current;
    if (!field) {
      return;
    }
    const start = field.selectionStart;
    const end = field.selectionEnd;
    const selected = body.slice(start, end);
    const updated = `${body.slice(0, start)}${marker}${selected}${marker}${body.slice(end)}`;
    setBody(updated);
    requestAnimationFrame(() => {
      field.focus();
      const selectionStart = start + marker.length;
      field.setSelectionRange(
        selectionStart,
        selectionStart + selected.length,
      );
    });
  }

  function submitNow() {
    setScheduleMode(false);
    formRef.current?.requestSubmit();
  }

  function submitScheduled() {
    setScheduleMode(true);
    setScheduleOpen(false);
    formRef.current?.requestSubmit();
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");

    const pendingRecipientText = recipientInput.trim();
    const pendingRecipients = extractEmails(pendingRecipientText);
    const unparsedPendingText = pendingRecipientText
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "")
      .replace(/[\s,;]+/g, "");
    if (pendingRecipientText && (!pendingRecipients.length || unparsedPendingText)) {
      setError(
        "Enter a complete email address, including its domain (for example name@example.com).",
      );
      return;
    }
    const finalRecipients = [
      ...new Set([...committedRecipients, ...pendingRecipients]),
    ];
    if (!finalRecipients.length) {
      setError("Add at least one valid recipient email address.");
      return;
    }
    if (finalRecipients.length > 10_000) {
      setError("A batch can include at most 10,000 recipients.");
      return;
    }
    if (senderId === "new" && !senderEmail.trim()) {
      setError("Enter an email address for the sender.");
      return;
    }

    const now = currentTimestamp();
    const scheduledStart = scheduledModeRef.current
      ? new Date(startAt)
      : new Date(now + 3_000);
    if (
      Number.isNaN(scheduledStart.getTime()) ||
      scheduledStart.getTime() <= now
    ) {
      setError("Choose a start time in the future.");
      return;
    }

    setSubmitting(true);
    idempotencyKey.current ??= crypto.randomUUID();

    try {
      let selectedSenderId = senderId;
      if (senderId === "new") {
        const senderResponse = await fetch(`${apiBaseUrl}/api/senders`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: senderEmail,
          }),
        });
        const senderData = await senderResponse.json();
        if (!senderResponse.ok) {
          throw new Error(senderData.error ?? "Could not add the sender.");
        }
        const sender: Sender = senderData.sender;
        selectedSenderId = sender.id;
        setSenderId(sender.id);
        onSenderCreated(sender);
      }

      const response = await fetch(`${apiBaseUrl}/api/email-batches`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          senderId: selectedSenderId,
          subject,
          body,
          recipients: finalRecipients,
          startAt: scheduledStart.toISOString(),
          delayBetweenEmailsMs: delaySeconds * 1000,
          hourlyLimit,
          idempotencyKey: idempotencyKey.current,
        }),
      });
      const result = await response.json();
      if (!response.ok) {
        throw new Error(result.error ?? "Could not schedule this email batch.");
      }

      onScheduled();
    } catch (submitError) {
      setError(
        submitError instanceof Error
          ? submitError.message
          : "Could not schedule this email batch.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="relative flex min-h-screen flex-col bg-white text-[#182230]">
      <header className="flex h-[60px] shrink-0 items-center gap-3 px-4 sm:px-6">
        <button
          type="button"
          aria-label="Back to inbox"
          onClick={onClose}
          disabled={submitting}
          className="rounded-md p-1.5 text-[#65717d] hover:bg-[#f4f6f5]"
        >
          <Icon name="arrow-left" size={18} />
        </button>
        <h1 className="flex-1 text-[17px] font-medium">Compose New Email</h1>
        <label
          title="Upload a recipient list"
          className="cursor-pointer rounded-md p-1.5 text-[#00a84d] hover:bg-[#f0fbf4]"
        >
          <Icon name="paperclip" size={17} />
          <input
            type="file"
            accept=".csv,.txt,text/csv,text/plain"
            className="sr-only"
            onChange={(event) => void handleFile(event.target.files?.[0])}
          />
        </label>
        <button
          type="button"
          aria-label="Choose send later time"
          aria-expanded={scheduleOpen}
          onClick={() => setScheduleOpen((open) => !open)}
          className="rounded-md p-1.5 text-[#00a84d] hover:bg-[#f0fbf4]"
        >
          <Icon name="clock" size={17} />
        </button>
        <button
          type="button"
          onClick={scheduledMode ? submitScheduled : submitNow}
          disabled={submitting}
          className="min-w-[78px] rounded-full border border-[#00ad50] px-4 py-1.5 text-[12px] font-medium text-[#009c46] hover:bg-[#f0fbf4] disabled:opacity-60"
        >
          {submitting
            ? "Sending..."
            : scheduledMode
              ? "Send Later"
              : "Send"}
        </button>
      </header>

      {scheduleOpen && (
        <aside className="absolute right-4 top-[58px] z-10 w-[250px] rounded-lg border border-[#e5e8eb] bg-white p-3 shadow-lg sm:right-6">
          <p className="text-[12px] font-semibold">Send Later</p>
          <label className="mt-4 block text-[11px] text-[#88929d]">
            Pick date &amp; time
            <input
              type="datetime-local"
              value={startAt}
              onChange={(event) => {
                setStartAt(event.target.value);
                setScheduleMode(true);
              }}
              className="mt-2 w-full border-b border-[#e4e8eb] bg-white pb-2 text-[12px] text-[#34404c] outline-none focus:border-[#00ad50]"
            />
          </label>
          <div className="mt-2 flex flex-col divide-y divide-[#f0f1f3] text-[12px] text-[#606b77]">
            {[
              ["Tomorrow", tomorrowAt(9)],
              ["Tomorrow, 10:00 AM", tomorrowAt(10)],
              ["Tomorrow, 11:00 AM", tomorrowAt(11)],
              ["Tomorrow, 3:00 PM", tomorrowAt(15)],
            ].map(([label, value]) => (
              <button
                key={label}
                type="button"
                onClick={() => {
                  setStartAt(value);
                  setScheduleMode(true);
                }}
                className="py-2 text-left hover:text-[#008f43]"
              >
                {label}
              </button>
            ))}
          </div>
          <div className="mt-5 flex justify-end gap-3 text-[12px]">
            <button
              type="button"
              onClick={() => setScheduleOpen(false)}
              className="px-2 py-1.5 hover:text-[#111827]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                setScheduleMode(true);
                setScheduleOpen(false);
              }}
              className="rounded-full border border-[#00ad50] px-4 py-1.5 font-medium text-[#009c46] hover:bg-[#f0fbf4]"
            >
              Done
            </button>
          </div>
        </aside>
      )}

      <form
        ref={formRef}
        onSubmit={handleSubmit}
        className="mx-auto w-full max-w-[970px] flex-1 px-4 pb-8 sm:px-7"
      >
        {senderId === "new" ? (
          <div className="grid gap-3 border-b border-[#edf0f2] py-3 sm:grid-cols-[115px_minmax(0,1fr)]">
            <span className="pt-2 text-right text-[11px] text-[#697481]">From</span>
            <input
              required
              type="email"
              value={senderEmail}
              onChange={(event) => setSenderEmail(event.target.value)}
              placeholder="Sender email"
              className="min-w-0 rounded-md bg-[#f5f6f6] px-3 py-2 text-[12px] outline-none focus:ring-1 focus:ring-[#00ad50]"
            />
          </div>
        ) : (
          <div className="grid grid-cols-[115px_1fr] items-center border-b border-[#edf0f2] py-3">
            <span className="text-right text-[11px] text-[#697481]">From</span>
            <select
              value={senderId}
              onChange={(event) => setSenderId(event.target.value)}
              className="ml-3 w-fit max-w-full rounded-md bg-[#f4f5f5] px-3 py-2 text-[12px] text-[#202b37] outline-none focus:ring-1 focus:ring-[#00ad50]"
            >
              {senders.map((sender) => (
                <option key={sender.id} value={sender.id}>
                  {sender.displayName
                    ? `${sender.displayName} — ${sender.email}`
                    : sender.email}
                </option>
              ))}
              <option value="new">Add a sender...</option>
            </select>
          </div>
        )}

        <div className="grid grid-cols-[115px_minmax(0,1fr)] items-start border-b border-[#edf0f2] py-3">
          <label htmlFor="recipients" className="pt-1 text-right text-[11px] text-[#697481]">
            To
          </label>
          <div className="ml-3 min-w-0">
            <div className="flex min-h-7 flex-wrap items-center gap-1.5">
              {committedRecipients.slice(0, 3).map((recipient) => (
                <span
                  key={recipient}
                  className="inline-flex max-w-[250px] items-center gap-1 rounded-full border border-[#00bd5a] bg-[#f3fcf6] px-2 py-0.5 text-[11px] text-[#344d3d]"
                >
                  <span className="break-all">{recipient}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${recipient}`}
                    onClick={() => removeRecipient(recipient)}
                    className="shrink-0 text-[#7b858f] hover:text-[#b42318]"
                  >
                    ×
                  </button>
                </span>
              ))}
              {committedRecipients.length > 3 && (
                <span className="rounded-full border border-[#00bd5a] bg-[#f3fcf6] px-2 py-0.5 text-[11px] text-[#344d3d]">
                  +{committedRecipients.length - 3}
                </span>
              )}
              <input
                id="recipients"
                type="text"
                value={recipientInput}
                onChange={(event) => {
                  setRecipientInput(event.target.value);
                  setUploadedFileName("");
                  setError("");
                }}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" ||
                    event.key === "," ||
                    event.key === ";"
                  ) {
                    event.preventDefault();
                    addRecipientInput();
                  }
                }}
                placeholder="Enter a full email address"
                autoComplete="email"
                inputMode="email"
                spellCheck={false}
                aria-describedby="recipient-entry-help"
                className="min-w-[180px] flex-1 bg-transparent py-1 text-[12px] outline-none placeholder:text-[#a2aab2]"
              />
              <button
                type="button"
                onClick={addRecipientInput}
                disabled={!recipientInput.trim()}
                className="rounded-full border border-[#00ad50] px-3 py-1 text-[11px] font-medium text-[#009c46] hover:bg-[#f0fbf4] disabled:cursor-not-allowed disabled:opacity-50"
              >
                Add
              </button>
              <label className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-[#00a84d] hover:text-[#008f43]">
                <Icon name="upload" size={14} />
                Upload List
                <input
                  type="file"
                  accept=".csv,.txt,text/csv,text/plain"
                  className="sr-only"
                  onChange={(event) => void handleFile(event.target.files?.[0])}
                />
              </label>
            </div>
            <p id="recipient-entry-help" className="mt-1 text-[10px] text-[#87919c]">
              Type the complete address, including .com, then press Enter or Add.
            </p>
            {(uploadedFileName || recipients.length > 0) && (
              <p className="mt-1 text-[10px] text-[#87919c]">
                {uploadedFileName ? `${uploadedFileName} · ` : ""}
                {recipients.length} unique email
                {recipients.length === 1 ? "" : "s"} added
              </p>
            )}
          </div>
        </div>

        <label className="grid grid-cols-[115px_minmax(0,1fr)] items-center border-b border-[#edf0f2] py-3">
          <span className="text-right text-[11px] text-[#697481]">Subject</span>
          <input
            required
            maxLength={255}
            value={subject}
            onChange={(event) => setSubject(event.target.value)}
            placeholder="Subject"
            className="ml-3 min-w-0 bg-transparent text-[13px] outline-none placeholder:text-[#a2aab2]"
          />
        </label>

        <div className="grid grid-cols-[115px_minmax(0,1fr)] items-center gap-3 border-b border-[#edf0f2] py-3">
          <span className="text-right text-[11px] text-[#697481]">
            Delay between emails
          </span>
          <div className="flex flex-wrap items-center gap-5">
            <input
              required
              aria-label="Delay between emails in seconds"
              type="number"
              min={0}
              max={3600}
              value={delaySeconds}
              onChange={(event) => setDelaySeconds(Number(event.target.value))}
              className="w-[58px] rounded-md border border-[#e8ebed] px-2 py-1.5 text-center text-[12px] outline-none focus:border-[#00ad50]"
            />
            <label className="flex items-center gap-2 text-[11px] text-[#202b37]">
              Hourly Limit
              <input
                required
                type="number"
                min={1}
                max={10_000}
                value={hourlyLimit}
                onChange={(event) => setHourlyLimit(Number(event.target.value))}
                className="w-[58px] rounded-md border border-[#e8ebed] px-2 py-1.5 text-center text-[12px] outline-none focus:border-[#00ad50]"
              />
            </label>
          </div>
        </div>

        <section className="mt-3 overflow-hidden rounded-lg bg-[#fafafa]">
          <label htmlFor="email-body" className="sr-only">
            Email body
          </label>
          <textarea
            ref={bodyRef}
            id="email-body"
            required
            rows={14}
            maxLength={100_000}
            value={body}
            onChange={(event) => setBody(event.target.value)}
            placeholder="Type your email..."
            className="min-h-[270px] w-full resize-y bg-transparent px-3 py-3 text-[13px] leading-6 outline-none placeholder:text-[#a2aab2]"
          />
          <div className="mx-3 mb-3 flex h-9 items-center gap-1 rounded-full bg-white px-2 text-[#7b858f]">
            <button
              type="button"
              aria-label="Bold selected text"
              onClick={() => formatSelection("**")}
              className="w-8 rounded px-2 py-1 text-[13px] font-bold hover:bg-[#f2f4f3]"
            >
              B
            </button>
            <button
              type="button"
              aria-label="Italicize selected text"
              onClick={() => formatSelection("*")}
              className="w-8 rounded px-2 py-1 text-[13px] italic hover:bg-[#f2f4f3]"
            >
              I
            </button>
            <button
              type="button"
              aria-label="Underline selected text"
              onClick={() => formatSelection("__")}
              className="w-8 rounded px-2 py-1 text-[13px] underline hover:bg-[#f2f4f3]"
            >
              U
            </button>
            <span className="mx-1 h-5 w-px bg-[#eceeef]" />
            <button
              type="button"
              aria-label="Quote selected text"
              onClick={() => formatSelection("> ")}
              className="rounded px-2 py-1 text-[13px] hover:bg-[#f2f4f3]"
            >
              “
            </button>
          </div>
        </section>

        {error && (
          <p role="alert" className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">
            {error}
          </p>
        )}
        <button type="submit" className="sr-only">
          Submit email batch
        </button>
      </form>
    </main>
  );
}

function currentTimestamp(): number {
  return Date.now();
}
