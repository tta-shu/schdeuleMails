"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { apiBaseUrl } from "../lib/api-url";

export default function Home() {
  const router = useRouter();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function submitPasswordAuth(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setSubmitting(true);

    try {
      const response = await fetch(
        `${apiBaseUrl}/auth/${mode === "login" ? "login" : "register"}`,
        {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email, password }),
        },
      );
      const result = (await response.json()) as { error?: string };
      if (!response.ok) {
        throw new Error(result.error ?? "Could not sign in.");
      }

      router.push("/dashboard");
    } catch (submitError) {
      setError(
        submitError instanceof Error
          ? submitError.message
          : "Could not sign in. Try again.",
      );
      setSubmitting(false);
    }
  }

  function changeMode(nextMode: "login" | "register") {
    setMode(nextMode);
    setPassword("");
    setError("");
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-white px-6 py-12 text-[#202124]">
      <section className="w-full max-w-[390px] rounded-lg border border-[#e6e8eb] bg-white px-7 py-8 sm:px-11 sm:py-10">
        <h1 className="text-center text-[30px] font-semibold tracking-tight">
          {mode === "login" ? "Sign in" : "Create account"}
        </h1>
        <form onSubmit={submitPasswordAuth} className="mt-6 space-y-4">
          <label
            htmlFor="email"
            className="block text-left text-xs font-medium text-[#3d4650]"
          >
            Email
            <input
              id="email"
              type="email"
              autoComplete="email"
              maxLength={320}
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className="mt-1.5 h-11 w-full rounded-lg border border-[#dfe3e7] px-3 text-sm outline-none transition focus:border-[#00ad50] focus:ring-2 focus:ring-[#00ad50]/15"
              placeholder="you@example.com"
            />
          </label>
          <label
            htmlFor="password"
            className="block text-left text-xs font-medium text-[#3d4650]"
          >
            Password
            <input
              id="password"
              type="password"
              autoComplete={
                mode === "login" ? "current-password" : "new-password"
              }
              minLength={mode === "register" ? 12 : 1}
              maxLength={128}
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className="mt-1.5 h-11 w-full rounded-lg border border-[#dfe3e7] px-3 text-sm outline-none transition focus:border-[#00ad50] focus:ring-2 focus:ring-[#00ad50]/15"
              placeholder="Enter your password"
            />
          </label>
          {mode === "register" && (
            <p className="text-left text-[11px] leading-4 text-[#7b858f]">
              Use at least 12 characters. Password recovery is not available yet.
            </p>
          )}
          {error && (
            <p
              role="alert"
              className="rounded-lg bg-red-50 p-3 text-left text-xs text-red-700"
            >
              {error}
            </p>
          )}
          <button
            type="submit"
            disabled={submitting}
            className="flex min-h-[42px] w-full items-center justify-center rounded-[10px] bg-[#00ad50] px-4 py-2 text-[13px] font-medium text-white transition hover:bg-[#009b47] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#00ad50] disabled:cursor-wait disabled:opacity-60"
          >
            {submitting
              ? "Please wait..."
              : mode === "login"
                ? "Sign in"
                : "Create account"}
          </button>
        </form>

        <a
          href={`${apiBaseUrl}/auth/google`}
          className="mt-5 flex min-h-[42px] w-full items-center justify-center gap-2 rounded-[10px] border border-[#dfe3e7] bg-white px-4 py-2 text-[13px] font-medium text-[#202124] transition hover:bg-[#f8faf9] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#00ad50]"
        >
          <svg aria-hidden="true" viewBox="0 0 48 48" className="h-4 w-4">
            <path
              fill="#4285F4"
              d="M43.6 24.5c0-1.4-.1-2.8-.4-4.1H24v7.8h11a9.4 9.4 0 0 1-4.1 6.2v5.1h6.6c3.9-3.6 6.1-8.8 6.1-15Z"
            />
            <path
              fill="#34A853"
              d="M24 44c5.5 0 10.1-1.8 13.5-4.8l-6.6-5.1c-1.8 1.2-4.1 2-6.9 2-5.3 0-9.8-3.6-11.4-8.4H5.8v5.2A20 20 0 0 0 24 44Z"
            />
            <path
              fill="#FBBC05"
              d="M12.6 27.7a12 12 0 0 1 0-7.4v-5.2H5.8a20 20 0 0 0 0 17.8l6.8-5.2Z"
            />
            <path
              fill="#EA4335"
              d="M24 11.9c3 0 5.7 1 7.8 3.1l5.8-5.8C34.1 5.8 29.5 4 24 4A20 20 0 0 0 5.8 15.1l6.8 5.2c1.6-4.8 6.1-8.4 11.4-8.4Z"
            />
          </svg>
          Continue with Google
        </a>
        <div className="my-5 flex items-center gap-3 text-[11px] text-[#a0a4aa]">
          <span className="h-px flex-1 bg-[#e7e9ec]" />
          <span>or</span>
          <span className="h-px flex-1 bg-[#e7e9ec]" />
        </div>
        <p className="text-center text-xs leading-5 text-[#838992]">
          {mode === "login"
            ? "New here?"
            : "Already have an account?"}{" "}
          <button
            type="button"
            onClick={() =>
              changeMode(mode === "login" ? "register" : "login")
            }
            className="font-medium text-[#008f43] hover:underline"
          >
            {mode === "login" ? "Create an account" : "Sign in"}
          </button>
        </p>
      </section>
    </main>
  );
}
