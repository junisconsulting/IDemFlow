import { useState, useEffect } from "react";
import { useMyMailAddress, noMailAddressToast } from "@/hooks/useMyMailAddress";
import { toast } from "sonner";
import { Mail, Send, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { useNotificationTemplates } from "@/hooks/useNotificationTemplates";
import { useGraphFetch } from "@/hooks/useGraphFetch";
import { useDelegatedToken } from "@/hooks/useDelegatedToken";
import { useSettings } from "@/contexts/SettingsContext";
import { MAIL_SEND_SCOPES } from "@/config/authConfig";
import { getErrorMessage } from "@/lib/errors";
import { bytesToBase64 } from "@/lib/base64";
import { customerLogoSrc, useBranding } from "@/hooks/useBranding";
import { ContentTemplateEditor } from "@/components/settings/ContentTemplateEditor";
import { EmailTemplateList } from "@/components/settings/EmailTemplateList";
import type { NotificationTemplate } from "@/types/notificationTemplate";
import type { NotificationContent } from "@/types/notificationContent";

const PREVIEW_DEBOUNCE_MS = 500;

/** How a rendered mail body references the customer logo (an inline attachment). */
const LOGO_CID = "cid:customer-logo";
/** The logo's <img> tag, removed when the logo cannot be attached. */
const LOGO_IMG = /<img\b[^>]*\bsrc\s*=\s*["']cid:customer-logo["'][^>]*>/gi;

/**
 * Attach the customer logo to a browser-sent test mail the way the backend's
 * send function does: an inline attachment the body's `cid:customer-logo`
 * points at. When the logo cannot be read (none stored, or the read fails)
 * the logo <img> is taken out, so the mail shows no broken image.
 */
async function withInlineLogo(body: string): Promise<{ body: string; attachments: object[] }> {
  if (!body.includes(LOGO_CID)) return { body, attachments: [] };
  try {
    const res = await fetch("/api/branding/logo");
    if (res.ok) {
      const contentType = res.headers.get("Content-Type")?.startsWith("image/jpeg") ? "image/jpeg" : "image/png";
      return {
        body,
        attachments: [
          {
            "@odata.type": "#microsoft.graph.fileAttachment",
            name: contentType === "image/jpeg" ? "logo.jpg" : "logo.png",
            contentType,
            contentBytes: bytesToBase64(await res.arrayBuffer()),
            isInline: true,
            contentId: "customer-logo",
          },
        ],
      };
    }
  } catch {
    // Fall through: the test mail goes out without the logo.
  }
  return { body: body.replace(LOGO_IMG, ""), attachments: [] };
}

/**
 * Editor for the standardized notification templates.
 *
 * Every template is a `NotificationContent` object — a fixed set of typed
 * slots. The admin edits fields through `ContentTemplateEditor`; the HTML
 * body is rendered centrally by the backend layout renderer. There is no
 * raw-HTML or free-form block mode — that is the deliberate "hard
 * standardization": all notification mails share one structure.
 */
export function EmailTemplateEditor() {
    const {
      templates,
      isLoading,
      error,
      saveTemplate,
      resetTemplate,
      renderTemplate,
      sendTestEmail,
    } = useNotificationTemplates();

    const graphFetch = useGraphFetch();

    const currentAdminEmail = useMyMailAddress();
    const acquireDelegatedToken = useDelegatedToken();
    const { settings } = useSettings();
    const backendConfigured = settings.notificationsEnabled;
    // The preview iframe cannot resolve cid:, so it loads the logo from its route.
    const logoSrc = customerLogoSrc(useBranding().customerLogoHash);

    const [selectedKey, setSelectedKey] = useState<string>("inactive-apps-disabled");
    const currentTemplate: NotificationTemplate | undefined = templates[selectedKey];
    // The Permission Watch mail is built per event in the backend; its
    // template supplies only the frame, so only the frame is shown.
    const frameOnly = selectedKey === "permission-watch";
    // These mails link into IDemFlow through the IDemFlow URL setting, never a document link.
    const noDocumentLink = frameOnly || selectedKey === "baseline-drift-changed";

    const [subject, setSubject] = useState("");
    const [content, setContent] = useState<NotificationContent | null>(null);
    // Document and FAQ links — configuration, not content, so they are
    // tracked separately from `content` and compared separately below.
    // `link` / `faqLink` are the trimmed values every consumer below uses.
    const [documentUrl, setDocumentUrl] = useState("");
    const link = documentUrl.trim();
    const [faqUrl, setFaqUrl] = useState("");
    const faqLink = faqUrl.trim();

    const [previewHtml, setPreviewHtml] = useState<string | null>(null);
    // The rendered sample's subject — shown for a frame-only template, whose
    // subject field is not used.
    const [previewSubject, setPreviewSubject] = useState("");
    const [isLoadingPreview, setIsLoadingPreview] = useState(false);
    const [isSendingDelegated, setIsSendingDelegated] = useState(false);
    const [isSendingBackend, setIsSendingBackend] = useState(false);
    const [isResetting, setIsResetting] = useState(false);
    const [isSaving, setIsSaving] = useState(false);

    // Load template when it changes
    useEffect(() => {
      if (!currentTemplate) return;
      setSubject(currentTemplate.subject);
      setContent(currentTemplate.content ?? null);
      setDocumentUrl(currentTemplate.documentUrl ?? "");
      setFaqUrl(currentTemplate.faqUrl ?? "");
      setPreviewHtml(null);
      setPreviewSubject("");
    }, [currentTemplate]);

    // Determine dirty state — subject or any content field changed
    const isDirty =
      !!currentTemplate &&
      (subject !== currentTemplate.subject ||
        link !== (currentTemplate.documentUrl ?? "") ||
        faqLink !== (currentTemplate.faqUrl ?? "") ||
        JSON.stringify(content) !== JSON.stringify(currentTemplate.content ?? null));

    // Unsaved changes warning
    useEffect(() => {
      if (!isDirty) return;
      const handler = (e: BeforeUnloadEvent) => {
        e.preventDefault();
      };
      window.addEventListener("beforeunload", handler);
      return () => window.removeEventListener("beforeunload", handler);
    }, [isDirty]);

    // Live preview — debounced render of the in-progress content
    useEffect(() => {
      const timer = setTimeout(async () => {
        if (!currentTemplate) return;
        setIsLoadingPreview(true);
        try {
          const rendered = await renderTemplate(selectedKey, {
            subject,
            content: content ?? undefined,
            documentUrl: link,
            faqUrl: faqLink,
          });
          setPreviewHtml(logoSrc ? rendered.body.split(LOGO_CID).join(logoSrc) : rendered.body);
          setPreviewSubject(rendered.subject);
        } catch (err) {
          console.error("Preview render failed:", err);
        } finally {
          setIsLoadingPreview(false);
        }
      }, PREVIEW_DEBOUNCE_MS);

      return () => clearTimeout(timer);
    }, [subject, content, link, faqLink, selectedKey, currentTemplate, renderTemplate, logoSrc]);

    // Subject validation
    const subjectError = !subject.trim() ? "Subject line is required." : null;
    // Mirror the backend rule: empty is fine (no link), otherwise https —
    // mail clients block mixed content, so an http link fails silently.
    const linkError = (value: string) =>
      value.length > 0 && !/^https:\/\//i.test(value)
        ? "Must start with https:// — http links are blocked by mail clients."
        : null;
    const documentUrlError = linkError(link);
    const faqUrlError = linkError(faqLink);
    const subjectWarning =
      !/\{\{.+?\}\}/.test(subject) && subject.trim()
        ? "Subject has no variables — all recipients see the same subject."
        : null;

    const handleSave = async () => {
      if (subjectError) {
        toast.error("Subject line is required");
        return;
      }
      const linkErr = documentUrlError || faqUrlError;
      if (linkErr) {
        toast.error(linkErr);
        return;
      }
      if (!content) {
        toast.error("This template has no editable content.");
        return;
      }
      setIsSaving(true);
      try {
        await saveTemplate(selectedKey, subject, content, link, faqLink);
        toast.success("Template saved");
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Failed to save template.");
      } finally {
        setIsSaving(false);
      }
    };

    const handleTestSendDelegated = async () => {
      if (!currentAdminEmail) {
        const { title, description } = noMailAddressToast(currentAdminEmail);
        toast.error(title, { description });
        return;
      }
      setIsSendingDelegated(true);
      try {
        const { subject: renderedSubject, body: renderedBody } = await renderTemplate(
          selectedKey,
          { subject, content: content ?? undefined, documentUrl: link, faqUrl: faqLink }
        );
        const { body: mailBody, attachments } = await withInlineLogo(renderedBody);

        await graphFetch("/me/sendMail", {
          method: "POST",
          scopes: MAIL_SEND_SCOPES,
          body: JSON.stringify({
            message: {
              subject: renderedSubject,
              body: { contentType: "HTML", content: mailBody },
              toRecipients: [{ emailAddress: { address: currentAdminEmail } }],
              ...(attachments.length > 0 && { attachments }),
            },
            saveToSentItems: true,
          }),
        });
        toast.success(`Test email sent to ${currentAdminEmail}`, {
          description: "Sent via your delegated Mail.Send permission.",
        });
      } catch (err) {
        toast.error(getErrorMessage(err) || "Failed to send test email.");
      } finally {
        setIsSendingDelegated(false);
      }
    };

    const handleTestSendBackend = async () => {
      if (!currentAdminEmail) {
        const { title, description } = noMailAddressToast(currentAdminEmail);
        toast.error(title, { description });
        return;
      }
      setIsSendingBackend(true);
      try {
        let bearerToken: string | undefined;
        if (settings.backendAuthMode === "delegated") {
          bearerToken = await acquireDelegatedToken(MAIL_SEND_SCOPES);
        }

        await sendTestEmail(
          selectedKey,
          currentAdminEmail,
          { subject, content: content ?? undefined, documentUrl: link, faqUrl: faqLink },
          bearerToken
        );
        toast.success(`Test email sent to ${currentAdminEmail}`, {
          description:
            settings.backendAuthMode === "delegated"
              ? "Sent via /me/sendMail (delegated mode)."
              : "Sent via the backend notification pipeline.",
        });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Failed to send test email.");
      } finally {
        setIsSendingBackend(false);
      }
    };

    const handleResetConfirmed = async () => {
      setIsResetting(true);
      try {
        const reset = await resetTemplate(selectedKey);
        setSubject(reset.subject);
        setContent(reset.content ?? null);
        // The server keeps both links across a reset — mirror that here
        // instead of clearing the fields the admin just filled in.
        setDocumentUrl(reset.documentUrl ?? "");
        setFaqUrl(reset.faqUrl ?? "");
        toast.success("Template reset to default");
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Failed to reset template.");
      } finally {
        setIsResetting(false);
      }
    };

    const bodyContent = (
      <>
        {error && (
          <div className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
            {error}
          </div>
        )}

        {isLoading && (
          <p className="text-sm text-muted-foreground">Loading templates...</p>
        )}

        {!isLoading && currentTemplate && (
          <div className="flex flex-col gap-6 md:flex-row md:items-start">
            <EmailTemplateList
              templates={templates}
              selectedKey={selectedKey}
              onSelect={setSelectedKey}
            />

            <div className="min-w-0 flex-1 space-y-6">
                <p className="text-sm text-muted-foreground">
                  {currentTemplate.description}
                </p>

                {/* Subject */}
                {frameOnly ? (
                  <p className="rounded-md bg-muted/30 px-3 py-2 text-sm text-muted-foreground">
                    Title, badge, summary, details and subject are set per event by IDemFlow.
                  </p>
                ) : (
                  <div className="grid gap-2">
                    <Label htmlFor="mail-subject">Email subject</Label>
                    <Input
                      id="mail-subject"
                      value={subject}
                      onChange={(e) => setSubject(e.target.value)}
                      placeholder="Email subject line (supports variables)"
                      className={subjectError ? "border-destructive" : ""}
                    />
                    {subjectError && (
                      <p className="text-xs text-destructive">{subjectError}</p>
                    )}
                    {subjectWarning && (
                      <p className="text-xs text-amber-600">{subjectWarning}</p>
                    )}
                  </div>
                )}

                {/* Document and FAQ links — per template, and per tenant. Not
                    part of the content model: pasting a link must not mark the
                    template as customized, and Reset keeps them. The
                    Permission Watch and drift mails use no document link. */}
                {!noDocumentLink && (
                  <div className="grid gap-2">
                    <Label htmlFor="mail-document-url">Document link</Label>
                    <Input
                      id="mail-document-url"
                      type="url"
                      inputMode="url"
                      value={documentUrl}
                      onChange={(e) => setDocumentUrl(e.target.value)}
                      placeholder="https://contoso.sharepoint.com/sites/it/onboarding-guide"
                      className={documentUrlError ? "border-destructive" : ""}
                    />
                    {documentUrlError ? (
                      <p className="text-xs text-destructive">{documentUrlError}</p>
                    ) : (
                      <p className="text-xs text-muted-foreground">
                        Where <code className="text-[11px]">{"{{documentUrl}}"}</code>{" "}
                        points — the guide or policy this mail refers to. Leave
                        empty and the link is dropped from the mail instead of
                        going nowhere. Survives &ldquo;Reset to default&rdquo;.
                      </p>
                    )}
                  </div>
                )}

                <div className="grid gap-2">
                  <Label htmlFor="mail-faq-url">FAQ link</Label>
                  <Input
                    id="mail-faq-url"
                    type="url"
                    inputMode="url"
                    value={faqUrl}
                    onChange={(e) => setFaqUrl(e.target.value)}
                    placeholder="https://contoso.sharepoint.com/sites/it/onboarding-guide#faq"
                    className={faqUrlError ? "border-destructive" : ""}
                  />
                  {faqUrlError ? (
                    <p className="text-xs text-destructive">{faqUrlError}</p>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      Set this and the mail carries a &ldquo;Something not
                      working?&rdquo; block with a button, below the steps —
                      where a recipient actually gets stuck. Leave it empty and
                      that block disappears entirely. Point it at the FAQ anchor
                      of the guide so people land on the answers, not on page
                      one.
                    </p>
                  )}
                </div>

                {/* Content form editor */}
                {content ? (
                  <ContentTemplateEditor
                    content={content}
                    variables={currentTemplate.variables}
                    onChange={setContent}
                    frameOnly={frameOnly}
                  />
                ) : (
                  <p className="text-sm text-muted-foreground">
                    This template has no editable content.
                  </p>
                )}

                {/* Preview — fullwidth below the editor */}
                <div className="space-y-3 border-t pt-6">
                  <div>
                    <div className="mb-2 text-xs font-medium text-muted-foreground">
                      Email Preview
                    </div>
                    <div className="mb-3 rounded-md bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                      <span className="font-mono text-foreground">Subject:</span>{" "}
                      {(frameOnly ? previewSubject : subject) || "(no subject)"}
                    </div>
                  </div>

                  <div className="relative overflow-hidden rounded-md border bg-white">
                    {previewHtml ? (
                      <iframe
                        title="Email preview"
                        srcDoc={previewHtml}
                        sandbox="allow-same-origin"
                        className="h-[500px] w-full"
                      />
                    ) : isLoadingPreview ? (
                      <Skeleton className="h-[500px] w-full" />
                    ) : (
                      <div className="flex h-[500px] w-full items-center justify-center text-xs text-muted-foreground">
                        No preview
                      </div>
                    )}
                  </div>
                </div>

                {/* Action buttons */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-6">
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button variant="ghost" size="sm" disabled={isResetting}>
                        <RotateCcw className="h-4 w-4" />
                        {isResetting ? "Resetting..." : "Reset to default"}
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>Reset template to default?</AlertDialogTitle>
                        <AlertDialogDescription>
                          This will replace your current edits with the shipped default template. This action cannot be undone.
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction onClick={handleResetConfirmed}>
                          Reset Template
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>

                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={handleTestSendDelegated}
                      disabled={isSendingDelegated}
                      title="Sends a preview to your own mailbox"
                    >
                      <Send className="h-4 w-4" />
                      {isSendingDelegated ? "Sending..." : "Preview in my inbox"}
                    </Button>
                    {backendConfigured && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={handleTestSendBackend}
                        disabled={isSendingBackend}
                        title="Tests the backend notification pipeline"
                      >
                        <Send className="h-4 w-4" />
                        {isSendingBackend ? "Sending..." : "Test production"}
                      </Button>
                    )}
                  </div>
                </div>
            </div>
          </div>
        )}
      </>
    );

    // Section header instead of Card chrome — the editor lives inside a
    // sub-tab alongside the other notification settings sections.
    return (
      <section className="section-container">
        <div className="space-y-1.5">
          <h3 className="section-title flex items-center gap-2">
            <Mail className="h-4 w-4 text-primary" />
            Email Templates
          </h3>
          <p className="text-sm text-muted-foreground">
            Every notification follows one standardized structure — edit the
            fields, the layout is rendered for you.
          </p>
        </div>
        {bodyContent}
        <div className="save-bar">
          <Button onClick={handleSave} disabled={!isDirty || isSaving}>
            {isSaving ? "Saving..." : "Save changes"}
          </Button>
        </div>
      </section>
    );
}
