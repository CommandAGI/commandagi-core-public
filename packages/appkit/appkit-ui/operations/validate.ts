/**
 * Validation of a value against the schema subset: the SDK's (`commandagi/design` schema.ts), the one check a document's
 * reader, the op panel and the app tool handler share. The op panel shows each issue under its field (in the viewer's
 * language, from the issue's code); the app tool handler and the reader answer with `describeIssue` (English).
 */
export { validate, describeIssue, issueField, type Issue, type IssueCode } from "commandagi/src/design/schema";
