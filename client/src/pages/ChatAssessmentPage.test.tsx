/**
 * @file Tests for the chat assessment flow on /chat.
 * Owner: Nisarg (integration) · Task: S2-NIS-13 · Issue: #280
 *
 * Covers the happy path (chat, confirm, result from the server), the urgent
 * result, and failures: start error, send error with retry, an expired
 * assessment, and the server asking for confirmation (409).
 * Scroll-to-top on result: Nisarg · S2-NIS-25 (#338)
 * Login renewed before the assessment is created, history refreshed, fresh
 * consent for each new assessment: Nisarg · S2-NIS-30 (#356)
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "../lib/queryClient";
import * as api from "../services/assessmentApi";
import { AssessmentApiError } from "../services/assessmentApi";
import { AuthApiError, getCurrentUser } from "../services/authApi";
import * as consentApi from "../services/consentApi";
import { useAssessmentStore } from "../stores/assessmentStore";
import { useAuthStore } from "../stores/authStore";
import { useConsentStore } from "../stores/consentStore";
import type { AssessmentResult, SendMessageResponse, SymptomRead } from "../types";
import {
  ChatAssessmentPage,
  ERROR_TEXT,
  forgetUsedConsents,
  LOGGED_OUT_NOTICE,
} from "./ChatAssessmentPage";

vi.mock("sonner", () => ({ toast: { warning: vi.fn() } }));

vi.mock("../services/consentApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/consentApi")>();
  return { ...actual, getCurrentPolicyVersion: vi.fn(), postConsent: vi.fn() };
});

vi.mock("../services/authApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/authApi")>();
  return { ...actual, getCurrentUser: vi.fn() };
});

vi.mock("../services/assessmentApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/assessmentApi")>();
  return {
    ...actual,
    createAssessment: vi.fn(),
    sendAssessmentMessage: vi.fn(),
    getAssessmentSymptoms: vi.fn(),
    updateAssessmentSymptoms: vi.fn(),
    analyzeAssessment: vi.fn(),
    getAssessmentResult: vi.fn(),
  };
});

const AID = "11111111-1111-4111-8111-111111111111";
const CONSENT = "22222222-2222-4222-8222-222222222222";
const SYMPTOM_ID = "33333333-3333-4333-8333-333333333333";

const reply = (content: string, nextState: SendMessageResponse["nextState"]): SendMessageResponse => ({
  message: { assessmentId: AID, content: "user text", role: "user" },
  assistantMessage: { id: `a-${content.length}`, assessmentId: AID, content, role: "assistant" },
  nextState,
});

const SYMPTOMS: SymptomRead[] = [
  { id: SYMPTOM_ID, name: "sore_throat", severity: "MODERATE", source: "AI_EXTRACTED" },
];

const RESULT: AssessmentResult = {
  assessmentId: AID,
  riskLevel: "SELF_CARE",
  conditions: [
    { name: "Sore throat (pharyngitis)", confidence: "LIKELY", rank: 1, why: "Because you reported sore throat." },
  ],
  guidance: ["Rest and drink plenty of fluids."],
  limitations: ["No physical examination was done."],
  disclaimer: "This is not a medical diagnosis. Always consult a qualified healthcare professional.",
};

/** Passes the stored consent ID down, as `App` does. */
function FromConsentStore() {
  const consentId = useConsentStore((s) => s.consentId) ?? CONSENT;
  return <ChatAssessmentPage consentId={consentId} />;
}

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <FromConsentStore />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** Agree in the consent dialog; the server returns a new consent record. */
async function agreeAgain(newConsentId: string) {
  vi.mocked(consentApi.getCurrentPolicyVersion).mockResolvedValue(consentApi.CURRENT_POLICY_VERSION);
  vi.mocked(consentApi.postConsent).mockResolvedValue({ consentId: newConsentId } as Awaited<
    ReturnType<typeof consentApi.postConsent>
  >);
  await screen.findByRole("dialog", { name: /consent/i });
  await userEvent.click(screen.getByLabelText("I have read and agree to the terms above"));
  await userEvent.click(screen.getByRole("button", { name: "I Agree" }));
}

async function sendMessage(text: string) {
  const input = await screen.findByRole("textbox");
  await waitFor(() => expect(input).toBeEnabled());
  await userEvent.type(input, text);
  await userEvent.click(screen.getByRole("button", { name: "Send" }));
}

const USER = { id: "44444444-4444-4444-8444-444444444444", email: "patient@example.com", createdAt: "2026-11-30T08:00:00Z" };

beforeEach(() => {
  useAssessmentStore.getState().clearAssessment();
  useAuthStore.setState({ user: null, status: "unauthenticated", errorMessage: null });
  forgetUsedConsents();
  useConsentStore.setState({ consentId: CONSENT, policyVersion: "1.0.0" });
  vi.mocked(api.createAssessment).mockResolvedValue({ id: AID, state: "START", consentId: CONSENT });
  vi.mocked(api.getAssessmentSymptoms).mockResolvedValue(SYMPTOMS);
  vi.mocked(api.updateAssessmentSymptoms).mockResolvedValue(SYMPTOMS);
  vi.mocked(api.analyzeAssessment).mockResolvedValue({ assessmentId: AID, state: "COMPLETED", resultAvailable: true });
  vi.mocked(api.getAssessmentResult).mockResolvedValue(RESULT);
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("ChatAssessmentPage", () => {
  it("runs chat, confirmation and the server's result end to end", async () => {
    vi.mocked(api.sendAssessmentMessage).mockResolvedValue(
      reply("Please review and confirm your symptoms.", "CONFIRMING"),
    );
    renderPage();

    await sendMessage("I have a sore throat");

    expect(api.createAssessment).toHaveBeenCalledWith({ consentId: CONSENT });
    expect(api.sendAssessmentMessage).toHaveBeenCalledWith(AID, { content: "I have a sore throat" });
    expect(await screen.findByText("Please review and confirm your symptoms.")).toBeInTheDocument();
    expect(await screen.findByText(/1\. Sore throat/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /Confirm & Analyze Symptoms/i }));

    expect((await screen.findAllByText("Sore throat (pharyngitis)")).length).toBeGreaterThan(0);
    expect(api.updateAssessmentSymptoms).toHaveBeenCalledWith(AID, {
      symptoms: [expect.objectContaining({ id: SYMPTOM_ID, name: "sore_throat" })],
    });
    expect(screen.getByText("What to do next")).toBeInTheDocument();
    expect(screen.getByText("No physical examination was done.")).toBeInTheDocument();
    // Never the result page's built-in sample data.
    expect(screen.queryByText(/Migraine with Photophobia/)).not.toBeInTheDocument();
  });

  it("opens the result scrolled to the top, not at the chat's scroll position", async () => {
    vi.mocked(api.sendAssessmentMessage).mockResolvedValue(reply("Please confirm.", "CONFIRMING"));
    const scrollTo = vi.spyOn(window, "scrollTo");
    renderPage();
    await sendMessage("I have a sore throat");
    await screen.findByText(/1\. Sore throat/);
    scrollTo.mockClear();

    await userEvent.click(screen.getByRole("button", { name: /Confirm & Analyze Symptoms/i }));

    await screen.findAllByText("Sore throat (pharyngitis)");
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
    scrollTo.mockRestore();
  });

  it("does not jump the page while the user is still chatting", async () => {
    vi.mocked(api.sendAssessmentMessage).mockResolvedValue(reply("How long?", "CLARIFYING"));
    renderPage();
    const input = await screen.findByRole("textbox");
    await waitFor(() => expect(input).toBeEnabled());
    const scrollTo = vi.spyOn(window, "scrollTo");

    await sendMessage("sore throat");
    await screen.findByText("How long?");

    expect(scrollTo).not.toHaveBeenCalled();
    scrollTo.mockRestore();
  });

  it("lets the user review symptoms before the server asks", async () => {
    vi.mocked(api.sendAssessmentMessage).mockResolvedValue(
      reply("How long have you had it?", "CLARIFYING"),
    );
    renderPage();
    await sendMessage("sore throat");

    await userEvent.click(await screen.findByRole("button", { name: /review my symptoms/i }));

    expect(await screen.findByText(/1\. Sore throat/)).toBeInTheDocument();
  });

  it("shows the emergency call first on an urgent result", async () => {
    vi.mocked(api.sendAssessmentMessage).mockResolvedValue(reply("Please confirm.", "CONFIRMING"));
    vi.mocked(api.getAssessmentResult).mockResolvedValue({
      ...RESULT,
      riskLevel: "URGENT",
      guidance: ["Call 112 now, or go to the nearest emergency department."],
      referral: { required: true, emergencyNumber: "112" },
    });
    renderPage();
    await sendMessage("severe chest pain");

    await userEvent.click(await screen.findByRole("button", { name: /Confirm & Analyze Symptoms/i }));

    expect(await screen.findByRole("link", { name: /Call emergency number 112 now/i })).toBeInTheDocument();
  });

  it("retries a failed message without repeating it in the conversation", async () => {
    vi.mocked(api.sendAssessmentMessage)
      .mockRejectedValueOnce(new AssessmentApiError(503))
      .mockResolvedValueOnce(reply("How long have you had it?", "CLARIFYING"));
    renderPage();
    await sendMessage("I have a headache");

    expect(await screen.findByText(ERROR_TEXT.send)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText("How long have you had it?")).toBeInTheDocument();
    expect(screen.getAllByText("I have a headache")).toHaveLength(1);
    expect(api.sendAssessmentMessage).toHaveBeenCalledTimes(2);
  });

  it("shows a retry when the assessment cannot be started", async () => {
    vi.mocked(api.createAssessment)
      .mockRejectedValueOnce(new AssessmentApiError(500))
      .mockResolvedValueOnce({ id: AID, state: "START", consentId: CONSENT });
    renderPage();

    expect(await screen.findByText(ERROR_TEXT.start)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => expect(api.createAssessment).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByRole("textbox")).toBeEnabled());
  });

  it("offers a new assessment when the old one has expired", async () => {
    vi.mocked(api.sendAssessmentMessage).mockRejectedValue(new AssessmentApiError(404));
    renderPage();
    await sendMessage("hello");

    expect(await screen.findByText(ERROR_TEXT.expired)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Start a new assessment" }));
    // The old consent record was used, so the new assessment needs its own (#356).
    await agreeAgain("66666666-6666-4666-8666-666666666666");

    await waitFor(() => expect(api.createAssessment).toHaveBeenCalledTimes(2));
  });

  it("opens the confirmation when the server refuses more chat (409)", async () => {
    vi.mocked(api.sendAssessmentMessage).mockRejectedValue(new AssessmentApiError(409));
    renderPage();
    await sendMessage("one more thing");

    expect(await screen.findByText(/1\. Sore throat/)).toBeInTheDocument();
  });

  it("asks for more detail when no symptoms were recognised", async () => {
    vi.mocked(api.sendAssessmentMessage).mockResolvedValue(reply("Please confirm.", "CONFIRMING"));
    vi.mocked(api.getAssessmentSymptoms).mockResolvedValue([]);
    renderPage();
    await sendMessage("hmm");

    expect(await screen.findByText(ERROR_TEXT.noSymptoms)).toBeInTheDocument();
  });

  describe("login before the assessment is created (#356)", () => {
    it("does not check the login for a guest", async () => {
      renderPage();

      await waitFor(() => expect(api.createAssessment).toHaveBeenCalled());
      expect(getCurrentUser).not.toHaveBeenCalled();
    });

    it("renews a logged-in user's login before creating the assessment", async () => {
      useAuthStore.setState({ user: USER, status: "authenticated" });
      vi.mocked(getCurrentUser).mockResolvedValue(USER);
      renderPage();

      await waitFor(() => expect(api.createAssessment).toHaveBeenCalled());
      expect(vi.mocked(getCurrentUser).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(api.createAssessment).mock.invocationCallOrder[0],
      );
      expect(useAuthStore.getState().status).toBe("authenticated");
      expect(toast.warning).not.toHaveBeenCalled();
    });

    it("shows the user as logged out and says the check won't be saved when the login has ended", async () => {
      useAuthStore.setState({ user: USER, status: "authenticated" });
      vi.mocked(getCurrentUser).mockRejectedValue(new AuthApiError(401));
      renderPage();

      await waitFor(() => expect(api.createAssessment).toHaveBeenCalled());
      expect(useAuthStore.getState()).toMatchObject({ user: null, status: "unauthenticated" });
      expect(toast.warning).toHaveBeenCalledWith(LOGGED_OUT_NOTICE);
    });

    it("still starts the assessment when the login check fails for another reason", async () => {
      useAuthStore.setState({ user: USER, status: "authenticated" });
      vi.mocked(getCurrentUser).mockRejectedValue(new TypeError("network"));
      renderPage();

      await waitFor(() => expect(api.createAssessment).toHaveBeenCalled());
      expect(useAuthStore.getState().status).toBe("authenticated");
      expect(toast.warning).not.toHaveBeenCalled();
    });
  });

  it("refreshes cached history once the result is shown (#356)", async () => {
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    vi.mocked(api.sendAssessmentMessage).mockResolvedValue(reply("Please confirm.", "CONFIRMING"));
    renderPage();
    await sendMessage("I have a sore throat");
    await screen.findByText(/1\. Sore throat/);

    await userEvent.click(screen.getByRole("button", { name: /Confirm & Analyze Symptoms/i }));
    await screen.findByText("What to do next");

    expect(invalidate).toHaveBeenCalledTimes(1);
    const { predicate } = invalidate.mock.calls[0][0] as unknown as {
      predicate: (q: { queryKey: unknown[] }) => boolean;
    };
    expect(predicate({ queryKey: ["assessment-history", 0] })).toBe(true);
    expect(predicate({ queryKey: ["assessment-history-recent", "u"] })).toBe(true);
    expect(predicate({ queryKey: ["profile"] })).toBe(false);
    invalidate.mockRestore();
  });

  describe("one consent record per assessment (#356)", () => {
    const NEW_CONSENT = "55555555-5555-4555-8555-555555555555";

    it("asks for consent again before a second assessment, then uses the new record", async () => {
      vi.mocked(api.sendAssessmentMessage).mockResolvedValue(reply("Please confirm.", "CONFIRMING"));
      renderPage();
      await sendMessage("I have a sore throat");
      await screen.findByText(/1\. Sore throat/);
      await userEvent.click(screen.getByRole("button", { name: /Confirm & Analyze Symptoms/i }));
      await screen.findByText("What to do next");

      await userEvent.click(screen.getAllByRole("button", { name: /Start a new assessment/i })[0]);
      const yes = screen.queryByRole("button", { name: "Yes, Start Over" });
      if (yes) await userEvent.click(yes);

      expect(await screen.findByRole("dialog", { name: /consent/i })).toBeInTheDocument();
      expect(api.createAssessment).toHaveBeenCalledTimes(1);

      await agreeAgain(NEW_CONSENT);

      await waitFor(() => expect(api.createAssessment).toHaveBeenCalledTimes(2));
      expect(api.createAssessment).toHaveBeenLastCalledWith({ consentId: NEW_CONSENT });
      expect(screen.queryByRole("dialog", { name: /consent/i })).not.toBeInTheDocument();
    });

    it("asks for consent when the page opens with a consent record already used", async () => {
      const first = renderPage();
      await waitFor(() => expect(api.createAssessment).toHaveBeenCalledTimes(1));
      first.unmount();
      useAssessmentStore.getState().clearAssessment();

      renderPage();

      expect(await screen.findByRole("dialog", { name: /consent/i })).toBeInTheDocument();
      expect(api.createAssessment).toHaveBeenCalledTimes(1);
    });
  });
});
