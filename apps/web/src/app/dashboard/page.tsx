"use client";

import { useEffect, useState } from "react";
import ComposeForm from "./compose-form";
import type { Sender } from "./compose-form";
import Icon from "../../components/icons";
import { apiBaseUrl } from "../../lib/api-url";

type User = {
  id: string;
  name: string;
  email: string;
  avatarUrl: string | null;
};

type EmailStatus = "scheduled" | "processing" | "sent" | "failed" | "cancelled";

type Email = {
  id: string;
  email: string;
  subject: string;
  snippet?: string;
  status: EmailStatus;
  scheduledAt?: string;
  sentAt?: string | null;
};

type EmailDetail = Email & {
  body: string;
  senderName: string;
  senderEmail: string;
};

type View = "scheduled" | "sent";
type StatusFilter = "all" | "scheduled" | "processing" | "sent" | "failed";

const statusLabels: Record<EmailStatus, string> = {
  scheduled: "Scheduled",
  processing: "Sending",
  sent: "Sent",
  failed: "Failed",
  cancelled: "Cancelled",
};

function initials(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join("") || "U"
  );
}

function formatTime(value: string | undefined): string {
  if (!value) {
    return "";
  }
  return new Date(value).toLocaleString(undefined, {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  });
}

function Avatar({
  user,
  size = "h-9 w-9",
}: {
  user: Pick<User, "name" | "avatarUrl">;
  size?: string;
}) {
  return user.avatarUrl ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={user.avatarUrl}
      alt=""
      referrerPolicy="no-referrer"
      className={`${size} shrink-0 rounded-full object-cover`}
    />
  ) : (
    <span
      aria-hidden="true"
      className={`flex ${size} shrink-0 items-center justify-center rounded-full bg-[#e6f7ed] text-xs font-semibold text-[#008f43]`}
    >
      {initials(user.name)}
    </span>
  );
}

export default function DashboardPage() {
  const [user, setUser] = useState<User | null>(null);
  const [emails, setEmails] = useState<Email[]>([]);
  const [counts, setCounts] = useState({ scheduled: 0, sent: 0 });
  const [senders, setSenders] = useState<Sender[]>([]);
  const [view, setView] = useState<View>("scheduled");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [composing, setComposing] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [slackConnected, setSlackConnected] = useState(false);
  const [slackTeamName, setSlackTeamName] = useState<string | null>(null);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<Email[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [filterOpen, setFilterOpen] = useState(false);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [selectedEmailId, setSelectedEmailId] = useState<string | null>(null);
  const [selectedEmail, setSelectedEmail] = useState<EmailDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");

  useEffect(() => {
    const controller = new AbortController();

    async function loadDashboard() {
      setLoading(true);
      setError("");

      try {
        const [
          userResponse,
          emailResponse,
          senderResponse,
          slackResponse,
          countsResponse,
        ] = await Promise.all([
          fetch(`${apiBaseUrl}/api/me`, {
            credentials: "include",
            signal: controller.signal,
          }),
          fetch(`${apiBaseUrl}/api/emails/${view}`, {
            credentials: "include",
            signal: controller.signal,
          }),
          fetch(`${apiBaseUrl}/api/senders`, {
            credentials: "include",
            signal: controller.signal,
          }),
          fetch(`${apiBaseUrl}/api/slack`, {
            credentials: "include",
            signal: controller.signal,
          }),
          fetch(`${apiBaseUrl}/api/emails/counts`, {
            credentials: "include",
            signal: controller.signal,
          }),
        ]);
        if (userResponse.status === 401) {
          window.location.replace("/");
          return;
        }
        if (!userResponse.ok) {
          throw new Error("Could not load your profile.");
        }

        const userData: { user: User } = await userResponse.json();
        setUser(userData.user);

        if (!emailResponse.ok) {
          throw new Error("Could not load email activity.");
        }
        if (!senderResponse.ok) {
          throw new Error("Could not load senders.");
        }
        if (!slackResponse.ok) {
          throw new Error("Could not load Slack connection status.");
        }
        if (!countsResponse.ok) {
          throw new Error("Could not load email counts.");
        }

        const emailData: { emails: Email[] } = await emailResponse.json();
        const senderData: { senders: Sender[] } = await senderResponse.json();
        const slackData: { connected: boolean; teamName: string | null } =
          await slackResponse.json();
        const countData: { counts: { scheduled: number; sent: number } } =
          await countsResponse.json();
        setEmails(emailData.emails);
        setSenders(senderData.senders);
        setSlackConnected(slackData.connected);
        setSlackTeamName(slackData.teamName);
        setCounts(countData.counts);
      } catch (loadError) {
        if (!controller.signal.aborted) {
          setError(
            loadError instanceof Error
              ? loadError.message
              : "Could not load your email activity.",
          );
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }

    void loadDashboard();
    return () => controller.abort();
  }, [refreshKey, view]);

  useEffect(() => {
    if (!selectedEmailId) {
      return;
    }

    const controller = new AbortController();
    async function loadEmailDetail() {
      setDetailLoading(true);
      setDetailError("");
      try {
        const response = await fetch(
          `${apiBaseUrl}/api/emails/${encodeURIComponent(selectedEmailId!)}`,
          { credentials: "include", signal: controller.signal },
        );
        const result = await response.json();
        if (!response.ok) {
          throw new Error(result.error ?? "Could not open this email.");
        }
        const data: { email: EmailDetail } = result;
        setSelectedEmail(data.email);
      } catch (loadError) {
        if (!controller.signal.aborted) {
          setDetailError(
            loadError instanceof Error
              ? loadError.message
              : "Could not open this email.",
          );
        }
      } finally {
        if (!controller.signal.aborted) {
          setDetailLoading(false);
        }
      }
    }

    void loadEmailDetail();
    return () => controller.abort();
  }, [selectedEmailId]);

  async function logout() {
    setError("");
    try {
      const response = await fetch(`${apiBaseUrl}/auth/logout`, {
        method: "POST",
        credentials: "include",
      });
      if (!response.ok) {
        throw new Error("Logout failed. Please try again.");
      }
      window.location.replace("/");
    } catch (logoutError) {
      setError(
        logoutError instanceof Error
          ? logoutError.message
          : "Logout failed. Please try again.",
      );
    }
  }

  async function disconnectSlack() {
    setError("");
    try {
      const response = await fetch(`${apiBaseUrl}/api/slack/disconnect`, {
        method: "POST",
        credentials: "include",
      });
      if (!response.ok) {
        throw new Error("Could not disconnect Slack.");
      }
      setSlackConnected(false);
      setSlackTeamName(null);
    } catch (disconnectError) {
      setError(
        disconnectError instanceof Error
          ? disconnectError.message
          : "Could not disconnect Slack.",
      );
    }
  }

  async function searchEmails(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = searchQuery.trim();
    if (!query) {
      setSearchResults(null);
      setSearchError("");
      return;
    }

    setSearching(true);
    setSearchError("");
    try {
      const params = new URLSearchParams({ q: query });
      if (statusFilter !== "all") {
        params.set("status", statusFilter);
      }
      const response = await fetch(
        `${apiBaseUrl}/api/emails/search?${params.toString()}`,
        { credentials: "include" },
      );
      const result = await response.json();
      if (!response.ok) {
        throw new Error(result.error ?? "Email search failed.");
      }
      const data: { emails: Email[] } = result;
      setSearchResults(data.emails);
    } catch (searchFailure) {
      setSearchError(
        searchFailure instanceof Error
          ? searchFailure.message
          : "Email search failed.",
      );
    } finally {
      setSearching(false);
    }
  }

  function changeView(nextView: View) {
    setView(nextView);
    setSelectedEmailId(null);
    setSelectedEmail(null);
    setSearchResults(null);
    setSearchQuery("");
    setSearchError("");
  }

  function refreshEmails() {
    setSelectedEmailId(null);
    setSelectedEmail(null);
    setSearchResults(null);
    setSearchQuery("");
    setRefreshKey((current) => current + 1);
  }

  function refreshScheduledEmails() {
    setView("scheduled");
    setSelectedEmailId(null);
    setSelectedEmail(null);
    setSearchResults(null);
    setSearchQuery("");
    setRefreshKey((current) => current + 1);
    setComposing(false);
  }

  function renderStatus(email: Email) {
    if (email.status === "scheduled" || email.status === "processing") {
      return (
        <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-[#ffd4b1] bg-[#fff4ea] px-2 py-0.5 text-[11px] font-medium text-[#c45b1a]">
          <Icon name="clock" size={12} />
          {email.status === "scheduled"
            ? formatTime(email.scheduledAt)
            : "Sending"}
        </span>
      );
    }
    const colors =
      email.status === "sent"
        ? "border-[#e5e8ec] bg-[#f2f4f6] text-[#657080]"
        : "border-[#f4d0d0] bg-[#fff1f1] text-[#b42318]";
    return (
      <span
        className={`inline-flex whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium ${colors}`}
      >
        {statusLabels[email.status]}
      </span>
    );
  }

  const visibleEmails = searchResults ?? emails;

  if (selectedEmailId) {
    return (
      <main className="min-h-screen bg-white text-[#182230]">
        <EmailReader
          user={user}
          email={selectedEmail}
          loading={detailLoading}
          error={detailError}
          onBack={() => {
            setSelectedEmailId(null);
            setSelectedEmail(null);
          }}
        />
      </main>
    );
  }

  if (composing) {
    return (
      <ComposeForm
        senders={senders}
        onClose={() => setComposing(false)}
        onSenderCreated={(sender) =>
          setSenders((current) =>
            current.some((existing) => existing.id === sender.id)
              ? current
              : [...current, sender],
          )
        }
        onScheduled={refreshScheduledEmails}
      />
    );
  }

  return (
    <main className="flex min-h-screen bg-white text-[#182230]">
      <aside className="relative flex min-h-screen w-[204px] shrink-0 flex-col border-r border-[#edf0f2] px-2.5 py-3">
        <a
          href="/dashboard"
          className="mb-1 px-2 font-mono text-[30px] font-black leading-9 tracking-[-0.08em] text-black"
          aria-label="ONB home"
        >
          ONB
        </a>

        <div className="relative">
          <button
            type="button"
            aria-expanded={profileMenuOpen}
            onClick={() => setProfileMenuOpen((open) => !open)}
            className="flex w-full items-center gap-2 rounded-xl bg-[#f5f7f6] px-2 py-2 text-left hover:bg-[#eff3f0]"
          >
            {user ? <Avatar user={user} size="h-8 w-8" /> : <span className="h-8 w-8 animate-pulse rounded-full bg-slate-200" />}
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[12px] font-semibold">
                {user?.name ?? "Loading profile"}
              </span>
              <span className="block truncate text-[10px] text-[#89929e]">
                {user?.email ?? ""}
              </span>
            </span>
            <Icon name="chevron-down" size={14} className="text-[#9099a4]" />
          </button>
          {profileMenuOpen && (
            <div className="absolute left-0 top-[calc(100%+6px)] z-20 w-64 rounded-xl border border-[#e7eaed] bg-white p-2 shadow-lg">
              <div className="border-b border-[#edf0f2] px-3 py-2">
                <p className="truncate text-sm font-semibold">{user?.name}</p>
                <p className="truncate text-xs text-[#88919c]">{user?.email}</p>
              </div>
              <div className="border-b border-[#edf0f2] px-3 py-2 text-xs">
                <p className="font-medium">Slack notifications</p>
                <p className="mt-1 text-[#77818d]">
                  {slackConnected
                    ? `Connected to ${slackTeamName ?? "Slack"}`
                    : "Not connected"}
                </p>
                {slackConnected ? (
                  <button
                    type="button"
                    onClick={() => void disconnectSlack()}
                    className="mt-2 text-[#07883f] hover:underline"
                  >
                    Disconnect Slack
                  </button>
                ) : (
                  <a
                    href={`${apiBaseUrl}/auth/slack`}
                    className="mt-2 inline-block text-[#07883f] hover:underline"
                  >
                    Connect Slack
                  </a>
                )}
              </div>
              <button
                type="button"
                onClick={() => void logout()}
                className="w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-[#f5f7f6]"
              >
                Log out
              </button>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => setComposing(true)}
          className="mt-2 flex h-8 items-center justify-center rounded-full border border-[#00ad50] text-[12px] font-medium text-[#009c46] transition hover:bg-[#f0fbf4]"
        >
          Compose
        </button>

        <p className="mb-1 mt-5 px-3 text-[9px] font-medium uppercase tracking-wide text-[#a2aab2]">
          Core
        </p>
        <nav aria-label="Email folders" className="space-y-0.5">
          <button
            type="button"
            aria-current={view === "scheduled" ? "page" : undefined}
            onClick={() => changeView("scheduled")}
            className={`flex h-8 w-full items-center gap-2 rounded-lg px-3 text-left text-[12px] ${
              view === "scheduled"
                ? "bg-[#e4f6ec] font-semibold text-[#23352a]"
                : "text-[#46515e] hover:bg-[#f6f8f7]"
            }`}
          >
            <Icon name="clock" size={15} />
            <span className="flex-1">Scheduled</span>
            <span className="text-[10px] text-[#89939f]">{counts.scheduled}</span>
          </button>
          <button
            type="button"
            aria-current={view === "sent" ? "page" : undefined}
            onClick={() => changeView("sent")}
            className={`flex h-8 w-full items-center gap-2 rounded-lg px-3 text-left text-[12px] ${
              view === "sent"
                ? "bg-[#e4f6ec] font-semibold text-[#23352a]"
                : "text-[#46515e] hover:bg-[#f6f8f7]"
            }`}
          >
            <Icon name="send" size={15} />
            <span className="flex-1">Sent</span>
            <span className="text-[10px] text-[#89939f]">{counts.sent}</span>
          </button>
        </nav>
      </aside>

      <section className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-[60px] items-center gap-3 px-4 sm:px-7">
          <form
            onSubmit={searchEmails}
            className="flex h-[34px] w-full max-w-[530px] items-center gap-2 rounded-full bg-[#f3f5f4] px-3 text-[#99a2ad]"
          >
            <Icon name="search" size={15} />
            <label htmlFor="email-search" className="sr-only">
              Search emails
            </label>
            <input
              id="email-search"
              type="search"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="Search"
              className="min-w-0 flex-1 bg-transparent text-xs text-[#24303c] outline-none placeholder:text-[#9aa3ae]"
            />
            {searching && (
              <span className="whitespace-nowrap text-[10px] text-[#7b858f]">
                Searching
              </span>
            )}
            {searchQuery && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => {
                  setSearchQuery("");
                  setSearchResults(null);
                  setSearchError("");
                }}
                className="text-[#82909c] hover:text-[#182230]"
              >
                ×
              </button>
            )}
          </form>
          <div className="relative">
            <button
              type="button"
              aria-label="Filter search results"
              aria-expanded={filterOpen}
              onClick={() => setFilterOpen((open) => !open)}
              className="rounded-md p-1.5 text-[#84909d] hover:bg-[#f4f6f5] hover:text-[#25313d]"
            >
              <Icon name="filter" size={15} />
            </button>
            {filterOpen && (
              <label className="absolute right-0 top-9 z-10 w-48 rounded-lg border border-[#e7eaed] bg-white p-3 text-xs shadow-lg">
                Filter search by status
                <select
                  value={statusFilter}
                  onChange={(event) =>
                    setStatusFilter(event.target.value as StatusFilter)
                  }
                  className="mt-2 w-full rounded-md border border-[#e5e8eb] bg-white px-2 py-1.5 text-xs"
                >
                  <option value="all">All statuses</option>
                  <option value="scheduled">Scheduled</option>
                  <option value="processing">Sending</option>
                  <option value="sent">Sent</option>
                  <option value="failed">Failed</option>
                </select>
                <button
                  type="button"
                  onClick={() => {
                    setFilterOpen(false);
                    if (searchQuery.trim()) {
                      const form = document.getElementById("email-search");
                      form?.closest("form")?.requestSubmit();
                    }
                  }}
                  className="mt-2 w-full rounded-md bg-[#00ad50] px-2 py-1.5 font-medium text-white hover:bg-[#009b47]"
                >
                  Apply
                </button>
              </label>
            )}
          </div>
          <button
            type="button"
            aria-label="Refresh emails"
            onClick={refreshEmails}
            className="rounded-md p-1.5 text-[#84909d] hover:bg-[#f4f6f5] hover:text-[#25313d]"
          >
            <Icon name="refresh" size={15} />
          </button>
        </div>

        {error && (
          <p role="alert" className="mx-5 mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">
            {error}
          </p>
        )}
        {searchError && (
          <p role="alert" className="mx-5 mb-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">
            {searchError}
          </p>
        )}

        <div className="border-t border-[#f1f2f4]">
          {loading ? (
            <p className="px-5 py-8 text-center text-sm text-[#7d8792]">
              Loading {view} emails...
            </p>
          ) : visibleEmails.length === 0 ? (
            <p className="px-5 py-10 text-center text-sm text-[#8c95a0]">
              {searchResults ? "No matching emails." : `No ${view} emails yet.`}
            </p>
          ) : (
            <ul aria-label={`${view} email list`}>
              {visibleEmails.map((email) => (
                <li key={email.id} className="border-b border-[#f0f1f3]">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedEmail(null);
                      setSelectedEmailId(email.id);
                    }}
                    className="grid min-h-[44px] w-full grid-cols-[minmax(115px,160px)_minmax(84px,auto)_minmax(0,1fr)_20px] items-center gap-2 px-4 text-left text-[12px] hover:bg-[#fafcfb] sm:gap-3 sm:px-5"
                  >
                    <span className="truncate font-medium text-[#202b37]">
                      To: {email.email}
                    </span>
                    <span>{renderStatus(email)}</span>
                    <span className="flex min-w-0 items-baseline gap-1.5 overflow-hidden">
                      <span className="shrink-0 truncate font-medium text-[#26313d]">
                        {email.subject}
                      </span>
                      {email.snippet && (
                        <span className="truncate text-[#a0a8b2]">
                          - {email.snippet}
                        </span>
                      )}
                    </span>
                    <Icon name="star" size={14} className="text-[#bdc4cc]" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    </main>
  );
}

function EmailReader({
  user,
  email,
  loading,
  error,
  onBack,
}: {
  user: User | null;
  email: EmailDetail | null;
  loading: boolean;
  error: string;
  onBack: () => void;
}) {
  return (
    <section className="min-w-0">
      <header className="flex min-h-[62px] items-center gap-3 border-b border-[#eff1f3] px-4 sm:px-6">
        <button
          type="button"
          aria-label="Back to inbox"
          onClick={onBack}
          className="rounded-md p-1.5 text-[#65717d] hover:bg-[#f4f6f5]"
        >
          <Icon name="arrow-left" size={18} />
        </button>
        <h1 className="min-w-0 flex-1 truncate text-[17px] font-medium text-[#202b37]">
          {user ? `${user.name.split(/\s+/)[0]}, hello there!` : "Email"}{" "}
          {email?.subject ? `| ${email.subject}` : ""}
        </h1>
        {user && <Avatar user={user} size="h-8 w-8" />}
      </header>

      {loading ? (
        <p className="p-8 text-center text-sm text-[#7d8792]">Opening email...</p>
      ) : error ? (
        <p role="alert" className="m-6 rounded-lg bg-red-50 p-4 text-sm text-red-700">
          {error}
        </p>
      ) : email ? (
        <article className="mx-auto w-full max-w-[850px] px-5 pb-12 pt-6 sm:px-10">
          <div className="flex flex-wrap items-start gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[#00c767] text-sm font-semibold text-white">
              {initials(email.senderName)}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <p className="truncate text-[13px] font-semibold text-[#293542]">
                  {email.senderName}{" "}
                  <span className="font-normal text-[#89939f]">
                    &lt;{email.senderEmail}&gt;
                  </span>
                </p>
                <p className="text-[11px] text-[#89939f]">
                  {formatTime(email.sentAt ?? email.scheduledAt)}
                </p>
              </div>
              <p className="mt-1 text-[11px] text-[#7f8994]">
                to me <span className="ml-1">⌄</span>
              </p>
            </div>
          </div>
          <div className="ml-12 mt-5 whitespace-pre-wrap text-[13px] leading-7 text-[#283542]">
            {email.body}
          </div>
          {email.status !== "sent" && (
            <p className="ml-12 mt-6 text-xs text-[#88929d]">
              {statusLabels[email.status]}
              {email.status === "scheduled" && email.scheduledAt
                ? ` for ${formatTime(email.scheduledAt)}`
                : ""}
            </p>
          )}
        </article>
      ) : null}
    </section>
  );
}
