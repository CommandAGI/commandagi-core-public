/**
 * The email app's agent tools: read, search, send and import into every mailbox the account has, CommandAGI's own and the
 * external ones it connected (Gmail and Workspace by Google sign-in, Outlook, IMAP/SMTP by app password; docs/outreach.md
 * § connected mailboxes). Each tool is one call of the mail app's own routes (`/email/addresses/…`), so an agent meets
 * the same gates a person does: the key's scopes, the account's level for an agent, and the send gate.
 *
 * No imports on purpose, as in the calendar's tools.ts: `@commandagi/apps-registry` types the array.
 */
export const TOOLS = [
  {
    name: "email_list_mailboxes",
    action: "view",
    description:
      "List the mailboxes you can read and send from: CommandAGI addresses and connected Gmail, Outlook and IMAP accounts. Each has an id the other email tools take.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "email_list_threads",
    action: "view",
    description: "List a mailbox's recent conversations, newest first. Pass the cursor a result gives to read further.",
    inputSchema: {
      type: "object",
      properties: {
        mailbox: { type: "string", description: "The mailbox id from email_list_mailboxes." },
        cursor: { type: "string" },
      },
      required: ["mailbox"],
      additionalProperties: false,
    },
  },
  {
    name: "email_search",
    action: "view",
    description: "Search a mailbox's conversations (the provider's search operators, e.g. from:, subject:).",
    inputSchema: {
      type: "object",
      properties: {
        mailbox: { type: "string" },
        query: { type: "string" },
        cursor: { type: "string" },
      },
      required: ["mailbox", "query"],
      additionalProperties: false,
    },
  },
  {
    name: "email_get_thread",
    action: "view",
    description: "Read one conversation's messages, with their bodies. Reading marks nothing read and sends no receipt.",
    inputSchema: {
      type: "object",
      properties: { mailbox: { type: "string" }, threadId: { type: "string" } },
      required: ["mailbox", "threadId"],
      additionalProperties: false,
    },
  },
  {
    name: "email_send",
    action: "sendEmail",
    description:
      "Send a message from a mailbox, From that mailbox's address. With threadId it replies in that conversation (In-Reply-To and References set, the provider's thread kept); without it, it starts a new one. A send cannot be undone.",
    inputSchema: {
      type: "object",
      properties: {
        mailbox: { type: "string" },
        to: { type: "string", description: "One address or a comma-separated list. A reply may omit it to answer the sender." },
        cc: { type: "array", items: { type: "string" } },
        bcc: { type: "array", items: { type: "string" } },
        subject: { type: "string", description: "A new conversation's subject. A reply keeps the conversation's." },
        text: { type: "string" },
        html: { type: "string" },
        threadId: { type: "string" },
        replyAll: { type: "boolean" },
      },
      required: ["mailbox", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "email_import",
    action: "configure",
    description:
      "Import an existing mailbox's mail into a mailbox: an mbox file or a zip of .eml files in your Drive (source file, path), an IMAP account (source imap, imap), or a connected Gmail (source gmail, connection). It starts the import and returns it at once; follow it with email_import_status. A message already in the mailbox is skipped.",
    inputSchema: {
      type: "object",
      properties: {
        mailbox: { type: "string", description: "The mailbox id from email_list_mailboxes, or its address." },
        source: { type: "string", enum: ["file", "imap", "gmail"] },
        path: { type: "string", description: "source file: the file's path in your Drive, e.g. mail-imports/old.mbox." },
        imap: {
          type: "object",
          description: "source imap: the account to read. folders: the folders to import (default: all but drafts).",
          properties: {
            host: { type: "string" },
            port: { type: "number" },
            tls: { type: "string", enum: ["tls", "starttls"] },
            username: { type: "string" },
            password: { type: "string" },
            folders: { type: "array", items: { type: "string" } },
          },
          required: ["host", "username", "password"],
          additionalProperties: false,
        },
        connection: { type: "string", description: "source gmail: the connected Gmail mailbox, foreign:<id>." },
      },
      required: ["mailbox", "source"],
      additionalProperties: false,
    },
  },
  {
    name: "email_import_status",
    action: "view",
    description:
      "An import into a mailbox: its status and counts (seen, imported, skipped, failed), with importId; without it, the mailbox's imports, newest first. cancel: true stops that import (it needs a key that may configure the mailbox).",
    inputSchema: {
      type: "object",
      properties: {
        mailbox: { type: "string", description: "The mailbox id from email_list_mailboxes, or its address." },
        importId: { type: "string" },
        cancel: { type: "boolean" },
      },
      required: ["mailbox"],
      additionalProperties: false,
    },
  },
] as const;
