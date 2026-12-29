'use client';

import { useEffect, useState } from 'react';
import { ProtectedRoute } from '@/components/protected-route';
import { ModuleHeader, ModulePage, ModuleTabs } from '@/components/module-layout';
import { AppShell } from '@/components/app-shell';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PasswordInput } from '@/components/ui/password-input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { api } from '@/lib/api';
import type { EmailConfig, EmailLog, EmailTriggerInfo } from '@/lib/types';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { useAuth } from '@/contexts/auth-context';
import { canModule } from '@/lib/permissions';

type Tab = 'config' | 'templates' | 'triggers' | 'test' | 'logs';

const TEMPLATE_LABELS: Record<string, string> = {
  shift_reminder: 'Shift reminder',
  invoice_sent: 'Invoice sent',
  payment_reminder: 'Payment reminder',
  payment_receipt: 'Payment receipt (invoice)',
  custom_receipt: 'Custom receipt',
  custom_receipt_reminder: 'Custom receipt reminder',
  statement: 'Statement of account',
  appointment: 'Appointment reminder',
  alert: 'System alert',
};

const TEMPLATE_VARS: Record<string, string> = {
  shift_reminder: '{date}, {site}, {shift}',
  invoice_sent: '{invoice_number}, {amount}, {due_date}, {client_name}, {company_name}',
  payment_reminder: '{invoice_number}, {amount}, {due_date}, {client_name}, {company_name}',
  payment_receipt: '{invoice_number}, {amount}',
  custom_receipt: '{receipt_number}, {amount}',
  custom_receipt_reminder: '{receipt_number}, {amount}, {due_date}, {due_text}, {client_name}, {company_name}',
  statement: '{period}, {amount}, {client_name}, {company_name}',
  appointment: '{date}, {time}',
  alert: '{message}',
};

const AUDIENCE_GROUPS: { id: EmailTriggerInfo['audience']; title: string; hint: string }[] = [
  { id: 'staff', title: 'Emails to staff', hint: 'Sent to guards and team members.' },
  { id: 'client', title: 'Emails to clients', hint: 'Invoices, reminders and receipts.' },
  { id: 'supplier', title: 'Emails to suppliers', hint: 'Payments you make.' },
  { id: 'internal', title: 'Internal alerts', hint: 'Sent to your admin and escalation contacts.' },
];

export default function EmailSettingsPage() {
  const { user } = useAuth();
  const canClearLogs = canModule(user, 'email_settings', 'logs_clear');
  const canEdit = canModule(user, 'email_settings', 'edit');
  const [triggers, setTriggers] = useState<Record<string, boolean>>({});
  const [savingTrigger, setSavingTrigger] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('config');
  const [config, setConfig] = useState<EmailConfig | null>(null);
  const [logs, setLogs] = useState<EmailLog[]>([]);
  const [templates, setTemplates] = useState<Record<string, string>>({});
  const [testTo, setTestTo] = useState('');
  const [testSubject, setTestSubject] = useState('Test email');
  const [testBody, setTestBody] = useState('<p>This is a test email from ControlOps.</p>');
  const [saving, setSaving] = useState(false);
  const [smtpServer, setSmtpServer] = useState('');
  const [smtpPort, setSmtpPort] = useState('');
  const [smtpUsername, setSmtpUsername] = useState('');
  const [smtpPassword, setSmtpPassword] = useState('');
  const [smtpFrom, setSmtpFrom] = useState('');
  const [smtpFromName, setSmtpFromName] = useState('');
  const [smtpCcEmail, setSmtpCcEmail] = useState('');
  const [saveToSent, setSaveToSent] = useState(true);
  const [imapServer, setImapServer] = useState('');
  const [imapPort, setImapPort] = useState('');
  const [imapFolder, setImapFolder] = useState('');
  const [savingSmtp, setSavingSmtp] = useState(false);
  const [clearingLogs, setClearingLogs] = useState(false);

  const load = () => {
    api.email.config().then((c) => {
      setConfig(c);
      setTemplates(c.templates || {});
      setTriggers(c.triggers || {});
      setSmtpServer(c.mail_server || '');
      setSmtpPort(c.mail_port != null ? String(c.mail_port) : '');
      setSmtpUsername(c.mail_username || '');
      setSmtpFrom(c.mail_from || '');
      setSmtpFromName(c.mail_from_name || '');
      setSmtpCcEmail(c.mail_cc_email || '');
      setSaveToSent(c.save_to_sent !== false);
      setImapServer(c.imap_server || '');
      setImapPort(c.imap_port != null ? String(c.imap_port) : '');
      setImapFolder(c.imap_sent_folder || '');
      setSmtpPassword('');
    }).catch(() => {});
    api.email.logs().then(setLogs).catch(() => {});
  };

  useEffect(() => { load(); }, []);

  const saveSmtp = async () => {
    if (!smtpServer.trim() || !smtpUsername.trim()) {
      toast.warning('SMTP host and username are required');
      return;
    }
    if (!config?.password_set && !smtpPassword.trim()) {
      toast.warning('SMTP password is required');
      return;
    }
    const portNum = smtpPort.trim() ? parseInt(smtpPort.trim(), 10) : null;
    if (smtpPort.trim() && (portNum == null || Number.isNaN(portNum) || portNum <= 0)) {
      toast.warning('Enter a valid port number');
      return;
    }
    const ccEmail = smtpCcEmail.trim();
    if (ccEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ccEmail)) {
      toast.warning('Enter a valid CC email address');
      return;
    }
    const imapPortNum = imapPort.trim() ? parseInt(imapPort.trim(), 10) : 0;
    if (imapPort.trim() && (Number.isNaN(imapPortNum) || imapPortNum <= 0 || imapPortNum > 65535)) {
      toast.warning('Enter a valid IMAP port number');
      return;
    }
    setSavingSmtp(true);
    try {
      const updated = await api.email.updateConfig({
        mail_server: smtpServer.trim(),
        mail_port: portNum,
        mail_username: smtpUsername.trim(),
        mail_from: smtpFrom.trim() || undefined,
        mail_from_name: smtpFromName.trim() || undefined,
        mail_cc_email: ccEmail,
        save_to_sent: saveToSent,
        imap_server: imapServer.trim(),
        imap_port: imapPortNum,
        imap_sent_folder: imapFolder.trim(),
        ...(smtpPassword.trim() ? { mail_password: smtpPassword } : {}),
      });
      setConfig(updated);
      setSmtpServer(updated.mail_server || '');
      setSmtpPort(updated.mail_port != null ? String(updated.mail_port) : '');
      setSmtpUsername(updated.mail_username || '');
      setSmtpFrom(updated.mail_from || '');
      setSmtpFromName(updated.mail_from_name || '');
      setSmtpCcEmail(updated.mail_cc_email || '');
      setSaveToSent(updated.save_to_sent !== false);
      setImapServer(updated.imap_server || '');
      setImapPort(updated.imap_port != null ? String(updated.imap_port) : '');
      setImapFolder(updated.imap_sent_folder || '');
      setSmtpPassword('');
      toast.success('SMTP settings saved');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Save failed');
    } finally {
      setSavingSmtp(false);
    }
  };

  const saveTemplates = async () => {
    setSaving(true);
    try {
      const updated = await api.email.updateConfig({ templates });
      setConfig(updated);
      setTemplates(updated.templates || {});
      toast.success('Email templates saved');
    } catch {
      toast.error('Save failed');
    } finally {
      setSaving(false);
    }
  };

  const toggleTrigger = async (keys: string[], on: boolean) => {
    const prev = triggers;
    const patch = Object.fromEntries(keys.map((k) => [k, on]));
    setTriggers((t) => ({ ...t, ...patch }));
    setSavingTrigger(keys.length === 1 ? keys[0] : '*');
    try {
      const updated = await api.email.updateConfig({ triggers: patch });
      setConfig(updated);
      setTriggers(updated.triggers || {});
      if (keys.length === 1) {
        const label = config?.trigger_catalog?.find((t) => t.key === keys[0])?.label ?? 'Email';
        toast.success(`${label} ${on ? 'turned on' : 'turned off'}`);
      } else {
        toast.success(on ? 'All emails turned on' : 'All emails turned off');
      }
    } catch (e) {
      setTriggers(prev);
      toast.error(e instanceof Error ? e.message : 'Could not save');
    } finally {
      setSavingTrigger(null);
    }
  };

  const sendTest = async () => {
    try {
      await api.email.test({ to_email: testTo, subject: testSubject, body: testBody });
      toast.success('Email sent');
      load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Send failed');
    }
  };

  const clearAllLogs = () => {
    toast.confirm(
      'Clear all email logs?',
      async () => {
        setClearingLogs(true);
        try {
          const res = await api.email.clearLogs();
          setLogs([]);
          toast.success(
            res.deleted
              ? `Cleared ${res.deleted} log${res.deleted === 1 ? '' : 's'}`
              : 'Email logs cleared'
          );
        } catch (e) {
          toast.error(e instanceof Error ? e.message : 'Could not clear logs');
        } finally {
          setClearingLogs(false);
        }
      },
      {
        label: 'Clear all',
        description:
          'This permanently deletes all email delivery logs for your company. This cannot be undone.',
      }
    );
  };

  return (
    <ProtectedRoute>
      <AppShell>
        <ModulePage>
          <ModuleHeader
            title="Email (SMTP)"
            description={
              !config?.enabled
                ? 'Email module is disabled for your account. Contact your administrator.'
                : !config?.smtp_configured
                  ? 'Configure SMTP below to start sending emails from ControlOps.'
                  : undefined
            }
          />

          <ModuleTabs
            tabs={[
              { id: 'config', label: 'Configuration' },
              { id: 'templates', label: 'Templates' },
              { id: 'triggers', label: 'Triggers (on/off)' },
              { id: 'test', label: 'Test send' },
              { id: 'logs', label: 'Logs' },
            ]}
            value={tab}
            onChange={setTab}
          />

          {tab === 'config' && (
            <div className="grid gap-4">
              <Card>
                <CardHeader><CardTitle>SMTP status</CardTitle></CardHeader>
                <CardContent className="grid grid-cols-2 gap-4 max-sm:gap-3 lg:grid-cols-4 [&>*]:min-w-0">
                  <div className="rounded-lg border p-4">
                    <p className="text-xs text-muted-foreground">Status</p>
                    <p className={cn('font-medium mt-1', config?.smtp_configured ? 'text-green-600 dark:text-green-400' : 'text-amber-600 dark:text-amber-400')}>
                      {config?.smtp_configured ? 'Configured' : 'Not configured'}
                    </p>
                  </div>
                  <div className="rounded-lg border p-4">
                    <p className="text-xs text-muted-foreground">From address</p>
                    <p className="font-medium mt-1 text-sm break-all">{config?.mail_from || '—'}</p>
                  </div>
                  <div className="rounded-lg border p-4">
                    <p className="text-xs text-muted-foreground">From name</p>
                    <p className="font-medium mt-1 text-sm">{config?.mail_from_name || '—'}</p>
                  </div>
                  <div className="rounded-lg border p-4">
                    <p className="text-xs text-muted-foreground">CC on invoice emails</p>
                    <p className="font-medium mt-1 text-sm break-all">{config?.mail_cc_email || '—'}</p>
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>SMTP configuration</CardTitle>
                  <p className="text-sm text-muted-foreground">
                    Enter your own outgoing mail server (SMTP) for sending invoices and other emails from ControlOps. All fields are editable — use your provider&apos;s host, port, and credentials.
                  </p>
                </CardHeader>
                <CardContent className="space-y-4 max-w-xl">
                  <div className="space-y-1.5">
                    <Label htmlFor="smtp_server">Host</Label>
                    <Input
                      id="smtp_server"
                      value={smtpServer}
                      onChange={(e) => setSmtpServer(e.target.value)}
                      placeholder="smtp.example.com"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="smtp_port">Port</Label>
                    <Input
                      id="smtp_port"
                      type="number"
                      min={1}
                      value={smtpPort}
                      onChange={(e) => setSmtpPort(e.target.value)}
                      placeholder="587"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="smtp_username">Username</Label>
                    <Input
                      id="smtp_username"
                      value={smtpUsername}
                      onChange={(e) => setSmtpUsername(e.target.value)}
                      placeholder="noreply@example.com"
                      autoComplete="off"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="smtp_password">Password</Label>
                    <PasswordInput
                      id="smtp_password"
                      value={smtpPassword}
                      onChange={(e) => setSmtpPassword(e.target.value)}
                      placeholder={config?.password_set ? '•••••••• (leave blank to keep current)' : 'Enter password'}
                      autoComplete="new-password"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="smtp_from">From email</Label>
                    <Input
                      id="smtp_from"
                      type="email"
                      value={smtpFrom}
                      onChange={(e) => setSmtpFrom(e.target.value)}
                      placeholder="invoices@yourcompany.com"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="smtp_from_name">From name</Label>
                    <Input
                      id="smtp_from_name"
                      value={smtpFromName}
                      onChange={(e) => setSmtpFromName(e.target.value)}
                      placeholder="Your Company Ltd"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="smtp_cc_email">CC email (invoices)</Label>
                    <Input
                      id="smtp_cc_email"
                      type="email"
                      value={smtpCcEmail}
                      onChange={(e) => setSmtpCcEmail(e.target.value)}
                      placeholder="you@yourcompany.com"
                    />
                    <p className="text-xs text-muted-foreground">
                      Copied automatically on every invoice and payment reminder email. Leave blank to turn off.
                    </p>
                  </div>
                  <div className="space-y-3 rounded-lg border p-4">
                    <label className="flex items-start gap-3 text-sm">
                      <input
                        type="checkbox"
                        className="mt-1 rounded border"
                        checked={saveToSent}
                        onChange={(e) => setSaveToSent(e.target.checked)}
                      />
                      <span>
                        <span className="font-medium">Keep a copy in my Sent folder</span>
                        <span className="block text-xs text-muted-foreground">
                          SMTP only delivers a message; it does not save it to your mailbox. With this on, ControlOps also
                          files each sent email in your Sent folder (over IMAP, using the same username and password) so it
                          shows in Apple Mail, Spark, Outlook and webmail. Gmail and Microsoft 365 already do this themselves.
                        </span>
                      </span>
                    </label>
                    {saveToSent ? (
                      <div className="grid gap-3 sm:grid-cols-3">
                        <div className="space-y-1.5 sm:col-span-2">
                          <Label htmlFor="imap_server">IMAP server</Label>
                          <Input
                            id="imap_server"
                            value={imapServer}
                            onChange={(e) => setImapServer(e.target.value)}
                            placeholder={smtpServer ? smtpServer.replace(/^smtp[.-]/i, 'imap.') : 'imap.example.com'}
                          />
                        </div>
                        <div className="space-y-1.5">
                          <Label htmlFor="imap_port">IMAP port</Label>
                          <Input
                            id="imap_port"
                            inputMode="numeric"
                            value={imapPort}
                            onChange={(e) => setImapPort(e.target.value)}
                            placeholder="993"
                          />
                        </div>
                        <div className="space-y-1.5 sm:col-span-3">
                          <Label htmlFor="imap_folder">Sent folder name</Label>
                          <Input
                            id="imap_folder"
                            value={imapFolder}
                            onChange={(e) => setImapFolder(e.target.value)}
                            placeholder="Detected automatically (for example Sent or Sent Items)"
                          />
                          <p className="text-xs text-muted-foreground">
                            Leave all three blank to work them out from your SMTP server. Filing is best effort: if your mail
                            server refuses it, the email is still delivered.
                          </p>
                        </div>
                      </div>
                    ) : null}
                  </div>
                  <Button
                    className="bg-primary hover:bg-primary-hover text-primary-foreground"
                    onClick={() => void saveSmtp()}
                    disabled={savingSmtp || !config?.enabled}
                  >
                    {savingSmtp ? 'Saving…' : 'Save SMTP settings'}
                  </Button>
                </CardContent>
              </Card>
            </div>
          )}

          {tab === 'templates' && (
            <Card>
              <CardHeader>
                <CardTitle>Email templates</CardTitle>
                <p className="text-sm text-muted-foreground">HTML templates for automatic system emails.</p>
              </CardHeader>
              <CardContent className="grid gap-4 sm:grid-cols-2">
                {Object.keys(TEMPLATE_LABELS).map((key) => (
                  <div key={key} className="space-y-1">
                    <Label>{TEMPLATE_LABELS[key]}</Label>
                    <p className="text-xs text-muted-foreground">Variables: {TEMPLATE_VARS[key]}</p>
                    <textarea
                      className="flex min-h-[72px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm font-mono"
                      value={templates[key] ?? ''}
                      onChange={(e) => setTemplates((t) => ({ ...t, [key]: e.target.value }))}
                    />
                  </div>
                ))}
                <div className="sm:col-span-2">
                  <Button variant="outline" onClick={saveTemplates} disabled={saving}>Save templates</Button>
                </div>
              </CardContent>
            </Card>
          )}

          {tab === 'triggers' && (
            <div className="grid gap-4">
              <Card>
                <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between space-y-0">
                  <div className="space-y-1">
                    <CardTitle>Email on / off</CardTitle>
                    <p className="text-sm text-muted-foreground max-w-2xl">
                      Choose which emails ControlOps sends. <strong>Automatic</strong> emails are skipped quietly when turned off.
                      <strong> Manual</strong> emails are the ones someone sends with a button; when turned off, that button shows a message instead of sending.
                      Test emails from the Test send tab always go out.
                    </p>
                  </div>
                  {canEdit && (config?.trigger_catalog?.length ?? 0) > 0 ? (
                    <div className="flex shrink-0 gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={savingTrigger !== null}
                        onClick={() => void toggleTrigger((config?.trigger_catalog ?? []).map((t) => t.key), true)}
                      >
                        All on
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={savingTrigger !== null}
                        onClick={() =>
                          toast.confirm('Turn off all emails?', () => void toggleTrigger((config?.trigger_catalog ?? []).map((t) => t.key), false), {
                            label: 'Turn all off',
                            description: 'Staff, clients and suppliers will not receive any emails from ControlOps until you turn them back on.',
                          })
                        }
                      >
                        All off
                      </Button>
                    </div>
                  ) : null}
                </CardHeader>
                {!config?.enabled || !config?.smtp_configured ? (
                  <CardContent>
                    <p className="text-sm text-amber-600 dark:text-amber-400">
                      {!config?.enabled
                        ? 'The Email module is disabled for your account, so no emails are sent whatever these switches say.'
                        : 'SMTP is not configured yet, so no emails are sent. Set it up on the Configuration tab.'}
                    </p>
                  </CardContent>
                ) : null}
              </Card>

              {AUDIENCE_GROUPS.map((group) => {
                const items = (config?.trigger_catalog ?? []).filter((t) => t.audience === group.id);
                if (items.length === 0) return null;
                return (
                  <Card key={group.id}>
                    <CardHeader>
                      <CardTitle>{group.title}</CardTitle>
                      <p className="text-sm text-muted-foreground">{group.hint}</p>
                    </CardHeader>
                    <CardContent className="divide-y rounded-lg border p-0">
                      {items.map((t) => {
                        const on = triggers[t.key] !== false;
                        const id = `email-trigger-${t.key}`;
                        return (
                          <div key={t.key} className="flex items-start justify-between gap-4 p-4">
                            <div className="space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <Label htmlFor={id} className="font-medium text-sm">{t.label}</Label>
                                <span
                                  className={cn(
                                    'rounded-full px-2 py-0.5 text-[11px] font-medium',
                                    t.mode === 'automatic'
                                      ? 'bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300'
                                      : 'bg-muted text-muted-foreground'
                                  )}
                                >
                                  {t.mode === 'automatic' ? 'Automatic' : 'Manual'}
                                </span>
                              </div>
                              <p className="text-sm text-muted-foreground">{t.description}</p>
                            </div>
                            <Switch
                              id={id}
                              checked={on}
                              disabled={!canEdit || savingTrigger !== null}
                              onCheckedChange={(v) => void toggleTrigger([t.key], v)}
                              aria-label={`${t.label}: ${on ? 'on' : 'off'}`}
                            />
                          </div>
                        );
                      })}
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}

          {tab === 'test' && (
            <Card>
              <CardHeader><CardTitle>Send test email</CardTitle></CardHeader>
              <CardContent className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label>Recipient</Label>
                  <Input type="email" value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="you@company.com" />
                </div>
                <div className="space-y-1">
                  <Label>Subject</Label>
                  <Input value={testSubject} onChange={(e) => setTestSubject(e.target.value)} />
                </div>
                <div className="space-y-1 sm:col-span-2">
                  <Label>Body (HTML)</Label>
                  <textarea
                    className="flex min-h-[80px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm font-mono"
                    value={testBody}
                    onChange={(e) => setTestBody(e.target.value)}
                  />
                </div>
                <div>
                  <Button variant="outline" onClick={sendTest} disabled={!config?.smtp_configured || !config?.enabled}>Send test</Button>
                </div>
              </CardContent>
            </Card>
          )}

          {tab === 'logs' && (
            <Card>
              <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between space-y-0">
                <div className="space-y-1">
                  <CardTitle>Delivery logs</CardTitle>
                  <p className="text-sm text-muted-foreground max-w-2xl">
                    <strong>Email Log Retention:</strong> Email logs are automatically retained for 30 days and will be permanently deleted after this period. You can also use <strong>Clear All</strong> to remove existing logs manually. Please ensure any information you may need for your records is retained separately before deletion.
                  </p>
                </div>
                {canClearLogs ? (
                  <Button
                    variant="outline"
                    className="shrink-0 text-destructive hover:text-destructive"
                    onClick={clearAllLogs}
                    disabled={clearingLogs || logs.length === 0}
                  >
                    {clearingLogs ? 'Clearing…' : 'Clear All'}
                  </Button>
                ) : null}
              </CardHeader>
              <CardContent>
                {logs.length === 0 ? (
                  <p className="text-muted-foreground text-sm">No emails sent yet.</p>
                ) : (
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Recipient</TableHead>
                        <TableHead>Subject</TableHead>
                        <TableHead>Template</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Sent</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {logs.map((l) => (
                        <TableRow key={l.id}>
                          <TableCell className="text-xs">{l.recipient}</TableCell>
                          <TableCell className="text-xs max-w-[160px] truncate">{l.subject || '—'}</TableCell>
                          <TableCell className="text-xs capitalize">{l.template_key?.replace(/_/g, ' ') || '—'}</TableCell>
                          <TableCell>
                            <span className={cn('text-xs capitalize', l.status === 'sent' ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400')}>{l.status}</span>
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">{new Date(l.sent_at).toLocaleString()}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </CardContent>
            </Card>
          )}
        </ModulePage>
      </AppShell>
    </ProtectedRoute>
  );
}
