import { useState, useCallback, useEffect } from "react";
import type { NotificationTemplate } from "@/types/notificationTemplate";
import type { NotificationContent } from "@/types/notificationContent";
import { adminFetch, refusalMessage } from "@/lib/adminApi";

/** Base URL for the notification template API */
const API_BASE = "/api/notification-templates";

/**
 * In-progress editor state the render and test-send endpoints accept, so a
 * preview reflects unsaved edits without a Save round-trip first.
 */
type TemplateOverrides = {
  subject?: string;
  content?: NotificationContent;
  documentUrl?: string;
  faqUrl?: string;
};

/**
 * Hook for reading and editing notification email templates on the backend.
 * Provides CRUD + test-send helpers so Settings pages can manage templates
 * without duplicating fetch logic.
 */
export function useNotificationTemplates() {
  const [templates, setTemplates] = useState<Record<string, NotificationTemplate>>({});
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  /** Fetch all templates from the backend */
  const fetchAll = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await adminFetch(API_BASE);
      if (!res.ok) throw new Error(await refusalMessage(res));
      const data = await res.json() as Record<string, NotificationTemplate>;
      setTemplates(data);
    } catch (err) {
      setError(
        err instanceof Error
          ? `Could not load templates: ${err.message}`
          : "Could not load templates."
      );
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => { fetchAll(); }, [fetchAll]);

  /**
   * Save subject + content + document/FAQ links for a template and refresh
   * local state. The backend re-derives the HTML body from `content` via the
   * central layout renderer — the editor never sends raw HTML.
   */
  const saveTemplate = useCallback(async (
    key: string,
    subject: string,
    content: NotificationContent,
    documentUrl: string,
    faqUrl: string,
  ) => {
    const res = await adminFetch(`${API_BASE}/${key}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subject, content, documentUrl, faqUrl }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Failed to save template: ${res.status}`);
    }
    const updated = await res.json() as NotificationTemplate;
    setTemplates((prev) => ({ ...prev, [key]: updated }));
    return updated;
  }, []);

  /** Reset a template to its shipped default */
  const resetTemplate = useCallback(async (key: string) => {
    const res = await adminFetch(`${API_BASE}/${key}/reset`, { method: "POST" });
    if (!res.ok) throw new Error(await refusalMessage(res));
    const tpl = await res.json() as NotificationTemplate;
    setTemplates((prev) => ({ ...prev, [key]: tpl }));
    return tpl;
  }, []);

  /**
   * Render a template to its final HTML server-side. Returns the fully
   * substituted subject + body — including the customer logo, contact
   * block, and "Powered by IDemFlow" attribution — without sending any
   * mail. Used for the live Preview pane and for the delegated "Send test
   * to me" path so the admin sees the same output a real recipient gets,
   * not the raw placeholder strings from the template's variable metadata.
   *
   * Optional `overrides` lets unsaved editor edits be rendered without a
   * Save round-trip first — pass the in-progress `content` object.
   */
  const renderTemplate = useCallback(async (
    key: string,
    overrides?: TemplateOverrides
  ): Promise<{ subject: string; body: string }> => {
    const res = await adminFetch(`${API_BASE}/${key}/render`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(overrides ?? {}),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Failed to render template: ${res.status}`);
    }
    return res.json();
  }, []);

  /**
   * Send a test email rendering the template with sample values.
   *
   * In delegated auth mode the caller must pass `bearerToken` — the user's
   * Mail.Send token — so the backend can call /me/sendMail as the admin.
   */
  const sendTestEmail = useCallback(async (
    key: string,
    to: string,
    overrides?: TemplateOverrides,
    bearerToken?: string
  ) => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (bearerToken) headers.Authorization = `Bearer ${bearerToken}`;
    const res = await adminFetch(`${API_BASE}/${key}/test-send`, {
      method: "POST",
      headers,
      body: JSON.stringify({ to, ...overrides }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Failed to send test email: ${res.status}`);
    }
  }, []);

  return {
    templates,
    isLoading,
    error,
    refetch: fetchAll,
    saveTemplate,
    resetTemplate,
    renderTemplate,
    sendTestEmail,
  };
}
