import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

// ---- plist value model -------------------------------------------------------
// The subset of plist types the workflow needs. Serialized to XML by plistXml().

type PlistValue =
  | string
  | number
  | boolean
  | PlistValue[]
  | { [key: string]: PlistValue };

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function xmlValue(v: PlistValue, indent: string): string {
  if (typeof v === "string") return `<string>${esc(v)}</string>`;
  if (typeof v === "number") {
    return Number.isInteger(v) ? `<integer>${v}</integer>` : `<real>${v}</real>`;
  }
  if (typeof v === "boolean") return v ? "<true/>" : "<false/>";
  if (Array.isArray(v)) {
    if (!v.length) return "<array/>";
    return `<array>\n${v.map((i) => `${indent}\t${xmlValue(i, indent + "\t")}`).join("\n")}\n${indent}</array>`;
  }
  const entries = Object.entries(v);
  if (!entries.length) return "<dict/>";
  return `<dict>\n${entries
    .map(([k, val]) => `${indent}\t<key>${esc(k)}</key>\n${indent}\t${xmlValue(val, indent + "\t")}`)
    .join("\n")}\n${indent}</dict>`;
}

export function plistXml(root: Record<string, PlistValue>): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n${xmlValue(root, "")}\n</plist>\n`;
}

// ---- token strings / variable references --------------------------------------

const OBJ = "￼"; // U+FFFC object replacement character

interface Attachment {
  uuid: string;
  name: string;
}

/** WFTextTokenString: literal text with ￼ placeholders bound to action outputs. */
function tokenString(parts: (string | Attachment)[]): Record<string, PlistValue> {
  let str = "";
  const ranges: Record<string, PlistValue> = {};
  for (const part of parts) {
    if (typeof part === "string") {
      str += part;
    } else {
      ranges[`{${str.length}, 1}`] = {
        OutputName: part.name,
        OutputUUID: part.uuid,
        Type: "ActionOutput",
      };
      str += OBJ;
    }
  }
  return {
    Value: { string: str, attachmentsByRange: ranges },
    WFSerializationType: "WFTextTokenString",
  };
}

/** WFTextTokenAttachment referencing a named Shortcuts variable (e.g. "Repeat Item"). */
function variableRef(name: string): Record<string, PlistValue> {
  return {
    Value: { Type: "Variable", VariableName: name },
    WFSerializationType: "WFTextTokenAttachment",
  };
}

/** WFTextTokenAttachment referencing an action's output. */
function outputRef(uuid: string, name: string): Record<string, PlistValue> {
  return {
    Value: { OutputName: name, OutputUUID: uuid, Type: "ActionOutput" },
    WFSerializationType: "WFTextTokenAttachment",
  };
}

function action(id: string, params: Record<string, PlistValue>): Record<string, PlistValue> {
  return {
    WFWorkflowActionIdentifier: id,
    WFWorkflowActionParameters: { UUID: randomUUID().toUpperCase(), ...params },
  };
}

function uuidOf(a: Record<string, PlistValue>): string {
  return (a.WFWorkflowActionParameters as Record<string, PlistValue>).UUID as string;
}

// ---- dictionary field values (WFJSONValues / WFHTTPHeaders / WFItems) ---------

function dictFieldValue(
  items: { key: string; value: Record<string, PlistValue> }[],
): Record<string, PlistValue> {
  return {
    Value: {
      WFDictionaryFieldValueItems: items.map((i) => ({
        WFItemType: 0,
        WFKey: {
          Value: { string: i.key },
          WFSerializationType: "WFTextTokenString",
        },
        WFValue: i.value,
      })),
    },
    WFSerializationType: "WFDictionaryFieldValue",
  };
}

// ---- the workflow -------------------------------------------------------------

export interface ShortcutConfig {
  /** Public base URL of the Yaren server, e.g. https://yaren.example.com (no trailing slash). */
  baseUrl: string;
  /** The person's personal bridge token. */
  token: string;
}

const REMINDERS_PATH = "/api/bridge/reminders";
const LIST_NAME = "Yaren";

export function buildShortcutWorkflow(cfg: ShortcutConfig): Record<string, PlistValue> {
  const base = cfg.baseUrl.replace(/\/+$/, "");
  const actions: Record<string, PlistValue>[] = [];

  const comment = (text: string) =>
    actions.push(action("is.workflow.actions.comment", { WFCommentActionText: text }));

  comment("Yaren: zieht die persönlichen Erinnerungen auf den iPhone und meldet Erledigtes zurück.");

  // Connection settings: one dictionary holding the base URL and the personal token.
  const settings = action("is.workflow.actions.dictionary", {
    CustomOutputName: "Yaren Verbindung",
    WFItems: dictFieldValue([
      { key: "base", value: { Value: { string: base }, WFSerializationType: "WFTextTokenString" } },
      { key: "token", value: { Value: { string: cfg.token }, WFSerializationType: "WFTextTokenString" } },
    ]),
  });
  actions.push(settings);
  const settingsUuid = uuidOf(settings);

  const baseValue = action("is.workflow.actions.getvalueforkey", {
    CustomOutputName: "Yaren Adresse",
    WFDictionaryKey: "base",
    WFGetDictionaryValueType: "Value",
    WFInput: outputRef(settingsUuid, "Yaren Verbindung"),
  });
  actions.push(baseValue);

  const tokenValue = action("is.workflow.actions.getvalueforkey", {
    CustomOutputName: "Yaren Kennwort",
    WFDictionaryKey: "token",
    WFGetDictionaryValueType: "Value",
    WFInput: outputRef(settingsUuid, "Yaren Verbindung"),
  });
  actions.push(tokenValue);

  const baseRef: Attachment = { uuid: uuidOf(baseValue), name: "Yaren Adresse" };
  const tokenRef: Attachment = { uuid: uuidOf(tokenValue), name: "Yaren Kennwort" };

  const url = (path: string): Record<string, PlistValue> =>
    tokenString([baseRef, `${path}?token=`, tokenRef]);

  // 1) Pull pending reminders.
  const getReminders = action("is.workflow.actions.downloadurl", {
    CustomOutputName: "Yaren Erinnerungen laden",
    Advanced: true,
    ShowHeaders: false,
    WFHTTPHeaders: dictFieldValue([]),
    WFHTTPMethod: "GET",
    WFURL: url(REMINDERS_PATH),
  });
  actions.push(getReminders);

  const addList = action("is.workflow.actions.getvalueforkey", {
    CustomOutputName: "Neue Erinnerungen",
    WFDictionaryKey: "add",
    WFGetDictionaryValueType: "Value",
    WFInput: outputRef(uuidOf(getReminders), "Response"),
  });
  actions.push(addList);

  // 2) Repeat over `add`: read fields, create the Apple reminder, collect the id.
  const repeatAddStart = action("is.workflow.actions.repeat.each", {
    CustomOutputName: "Jede neue Erinnerung",
    GroupingIdentifier: randomUUID().toUpperCase(),
    WFControlFlowMode: 0,
    WFInput: outputRef(uuidOf(addList), "Dictionary Value"),
  });
  actions.push(repeatAddStart);
  const repeatAddGroup = (repeatAddStart.WFWorkflowActionParameters as Record<string, PlistValue>)
    .GroupingIdentifier as string;

  const field = (key: string, name: string) =>
    action("is.workflow.actions.getvalueforkey", {
      CustomOutputName: name,
      WFDictionaryKey: key,
      WFGetDictionaryValueType: "Value",
      WFInput: variableRef("Repeat Item"),
    });

  const fTitle = field("title", "Titel");
  const fNotes = field("notes", "Notizen");
  const fDue = field("dueAt", "Zeitpunkt");
  const fId = field("id", "Kennung");
  actions.push(fTitle, fNotes, fDue, fId);

  const newReminder = action("is.workflow.actions.addnewreminder", {
    CustomOutputName: "In Erinnerungen anlegen",
    WFCalendarItemTitle: tokenString([
      { uuid: uuidOf(fTitle), name: "Dictionary Value" },
    ]),
    WFCalendarItemNotes: tokenString([{ uuid: uuidOf(fNotes), name: "Dictionary Value" }]),
    WFCalendarItemCalendar: LIST_NAME,
    WFCalendarDescriptor: { IsAllCalendar: false, Title: LIST_NAME },
    WFCalendarItemAlert: true,
    WFAlertTrigger: "At Time",
    WFAlertCustomTime: tokenString([{ uuid: uuidOf(fDue), name: "Dictionary Value" }]),
  });
  actions.push(newReminder);

  actions.push(
    action("is.workflow.actions.appendvariable", {
      CustomOutputName: "Übernommene Kennungen",
      WFVariableName: "Yaren Exportiert",
      WFInput: outputRef(uuidOf(fId), "Dictionary Value"),
    }),
  );

  actions.push(
    action("is.workflow.actions.repeat.each", {
      GroupingIdentifier: repeatAddGroup,
      WFControlFlowMode: 2,
    }),
  );

  // Tell Yaren which reminders the Apple side now owns.
  const joinIds = action("is.workflow.actions.text.combine", {
    CustomOutputName: "Kennungen zusammenführen",
    "Show-text": true,
    WFTextSeparator: "Custom",
    WFTextCustomSeparator: "\n",
    text: variableRef("Yaren Exportiert"),
  });
  actions.push(joinIds);

  actions.push(
    action("is.workflow.actions.downloadurl", {
      CustomOutputName: "Übernahme bestätigen",
      Advanced: true,
      ShowHeaders: false,
      WFHTTPHeaders: dictFieldValue([]),
      WFHTTPBodyType: "JSON",
      WFHTTPMethod: "POST",
      WFJSONValues: dictFieldValue([
        {
          key: "exported",
          value: outputRef(uuidOf(joinIds), "Combined Text"),
        },
      ]),
      WFURL: url(`${REMINDERS_PATH}/ack`),
    }),
  );

  // 3) Report reminders completed in the Apple "Yaren" list.
  const findDone = action("is.workflow.actions.filter.reminders", {
    CustomOutputName: "Erledigte in Yaren",
    WFContentItemFilter: {
      Value: {
        WFActionParameterFilterPrefix: 1,
        WFActionParameterFilterTemplates: [
          {
            Operator: 4,
            Property: "List",
            Removable: true,
            Values: {
              Enumeration: {
                Value: { string: LIST_NAME },
                WFSerializationType: "WFStringSubstitutableState",
              },
            },
          },
          {
            Operator: 4,
            Property: "Is Completed",
            Removable: true,
            Values: { Bool: true },
          },
        ],
        WFContentPredicateBoundedDate: false,
      },
      WFSerializationType: "WFContentPredicateTableTemplate",
    },
  });
  actions.push(findDone);

  const repeatDoneStart = action("is.workflow.actions.repeat.each", {
    CustomOutputName: "Jede erledigte Erinnerung",
    GroupingIdentifier: randomUUID().toUpperCase(),
    WFControlFlowMode: 0,
    WFInput: outputRef(uuidOf(findDone), "Reminders"),
  });
  actions.push(repeatDoneStart);
  const repeatDoneGroup = (repeatDoneStart.WFWorkflowActionParameters as Record<string, PlistValue>)
    .GroupingIdentifier as string;

  const doneTitle = action("is.workflow.actions.properties.reminders", {
    CustomOutputName: "Titel",
    WFContentItemPropertyName: "Title",
    WFInput: variableRef("Repeat Item"),
  });
  actions.push(doneTitle);

  actions.push(
    action("is.workflow.actions.appendvariable", {
      CustomOutputName: "Erledigte Titel",
      WFVariableName: "Yaren Erledigt",
      WFInput: outputRef(uuidOf(doneTitle), "Title"),
    }),
  );

  actions.push(
    action("is.workflow.actions.repeat.each", {
      GroupingIdentifier: repeatDoneGroup,
      WFControlFlowMode: 2,
    }),
  );

  const joinTitles = action("is.workflow.actions.text.combine", {
    CustomOutputName: "Titel zusammenführen",
    "Show-text": true,
    WFTextSeparator: "Custom",
    WFTextCustomSeparator: "\n",
    text: variableRef("Yaren Erledigt"),
  });
  actions.push(joinTitles);

  actions.push(
    action("is.workflow.actions.downloadurl", {
      CustomOutputName: "Erledigtes melden",
      Advanced: true,
      ShowHeaders: false,
      WFHTTPHeaders: dictFieldValue([]),
      WFHTTPBodyType: "JSON",
      WFHTTPMethod: "POST",
      WFJSONValues: dictFieldValue([
        { key: "titles", value: outputRef(uuidOf(joinTitles), "Combined Text") },
      ]),
      WFURL: url(`${REMINDERS_PATH}/completed`),
    }),
  );

  // 4) Done.
  actions.push(
    action("is.workflow.actions.notification", {
      CustomOutputName: "Fertig",
      WFNotificationActionTitle: { Value: { string: "Yaren" }, WFSerializationType: "WFTextTokenString" },
      WFNotificationActionBody: { Value: { string: "Erinnerungen abgeglichen" }, WFSerializationType: "WFTextTokenString" },
    }),
  );

  return {
    WFWorkflowActions: actions,
    WFWorkflowClientVersion: "2700.0.4",
    WFWorkflowClientRelease: "26A0000a",
    WFWorkflowMinimumClientVersion: 900,
    WFWorkflowMinimumClientVersionString: "900",
    WFWorkflowHasOutputFallback: false,
    WFWorkflowHasShortcutInputVariables: false,
    WFWorkflowIcon: {
      WFWorkflowIconGlyphNumber: 61587, // checklist
      WFWorkflowIconStartColor: 431817727, // teal
    },
    WFWorkflowImportQuestions: [],
    WFWorkflowInputContentItemClasses: [],
    WFWorkflowName: "Yaren Erinnerungen",
    WFWorkflowOutputContentItemClasses: [],
    WFWorkflowTypes: [],
  };
}

/** WFTextTokenAttachment for the shortcut/extension input. */
function extensionInputRef(): Record<string, PlistValue> {
  return {
    Value: { Type: "ExtensionInput" },
    WFSerializationType: "WFTextTokenAttachment",
  };
}

/** Conditional actions wrap variable picks in one extra {Type,Variable} object. */
function conditionalInput(ref: Record<string, PlistValue>): Record<string, PlistValue> {
  return { Type: "Variable", Variable: ref };
}

function workflowEnvelope(
  name: string,
  actions: Record<string, PlistValue>[],
  opts: {
    glyph: number;
    color: number;
    inputClasses?: string[];
    types?: string[];
    hasInputVariables?: boolean;
  },
): Record<string, PlistValue> {
  return {
    WFWorkflowActions: actions,
    WFWorkflowClientVersion: "2700.0.4",
    WFWorkflowClientRelease: "26A0000a",
    WFWorkflowMinimumClientVersion: 900,
    WFWorkflowMinimumClientVersionString: "900",
    WFWorkflowHasOutputFallback: false,
    WFWorkflowHasShortcutInputVariables: opts.hasInputVariables ?? false,
    WFWorkflowIcon: {
      WFWorkflowIconGlyphNumber: opts.glyph,
      WFWorkflowIconStartColor: opts.color,
    },
    WFWorkflowImportQuestions: [],
    WFWorkflowInputContentItemClasses: opts.inputClasses ?? [],
    WFWorkflowName: name,
    WFWorkflowOutputContentItemClasses: [],
    WFWorkflowTypes: opts.types ?? [],
  };
}

/** Workflow for one-tap Clock timers. Input may be minutes as text/number; otherwise it asks. */
export function buildTimerWorkflow(): Record<string, PlistValue> {
  const actions: Record<string, PlistValue>[] = [];

  actions.push(
    action("is.workflow.actions.comment", {
      WFCommentActionText:
        "Yaren Timer: Minuten als Shortcut-Eingabe akzeptieren oder nachfragen und den iPhone-Timer starten.",
    }),
  );

  const detect = action("is.workflow.actions.detect.number", {
    CustomOutputName: "Erkannte Minuten",
    WFInput: extensionInputRef(),
  });
  actions.push(detect);

  const count = action("is.workflow.actions.count", {
    CustomOutputName: "Anzahl erkannter Minuten",
    WFCountType: "Items",
    WFInput: outputRef(uuidOf(detect), "Erkannte Minuten"),
    Input: outputRef(uuidOf(detect), "Erkannte Minuten"),
  });
  actions.push(count);

  const group = randomUUID().toUpperCase();
  actions.push(
    action("is.workflow.actions.conditional", {
      GroupingIdentifier: group,
      WFControlFlowMode: 0,
      WFCondition: 4, // is
      WFNumberValue: 0,
      WFInput: conditionalInput(outputRef(uuidOf(count), "Anzahl erkannter Minuten")),
    }),
  );

  const ask = action("is.workflow.actions.ask", {
    CustomOutputName: "Gefragte Minuten",
    WFAskActionPrompt: "Für wie viele Minuten?",
    WFInputType: "Number",
  });
  actions.push(ask);
  actions.push(
    action("is.workflow.actions.setvariable", {
      WFVariableName: "Minuten",
      WFInput: outputRef(uuidOf(ask), "Gefragte Minuten"),
    }),
  );

  actions.push(
    action("is.workflow.actions.conditional", {
      GroupingIdentifier: group,
      WFControlFlowMode: 1,
    }),
  );

  const first = action("is.workflow.actions.getitemfromlist", {
    CustomOutputName: "Erste Minutenzahl",
    WFInput: outputRef(uuidOf(detect), "Erkannte Minuten"),
    WFItemSpecifier: "First Item",
  });
  actions.push(first);
  actions.push(
    action("is.workflow.actions.setvariable", {
      WFVariableName: "Minuten",
      WFInput: outputRef(uuidOf(first), "Erste Minutenzahl"),
    }),
  );

  actions.push(
    action("is.workflow.actions.conditional", {
      GroupingIdentifier: group,
      WFControlFlowMode: 2,
    }),
  );

  actions.push(
    action("is.workflow.actions.timer.start", {
      WFDuration: {
        Value: { Magnitude: variableRef("Minuten"), Unit: "min" },
        WFSerializationType: "WFQuantityFieldValue",
      },
    }),
  );

  return workflowEnvelope("Yaren Timer", actions, {
    glyph: 61504, // timer
    color: 4292093695, // orange
    inputClasses: ["WFStringContentItem", "WFNumberContentItem"],
    hasInputVariables: true,
  });
}

/** Share-sheet workflow: encode a shared Instagram/TikTok/web link and hand it to Reyhan. */
export function buildShareRecipeWorkflow(baseUrl: string): Record<string, PlistValue> {
  const base = baseUrl.replace(/\/+$/, "");
  const actions: Record<string, PlistValue>[] = [];

  actions.push(
    action("is.workflow.actions.comment", {
      WFCommentActionText: "Teilt einen Rezept-Link aus Instagram, TikTok oder dem Browser mit Reyhan.",
    }),
  );

  const urls = action("is.workflow.actions.detect.link", {
    CustomOutputName: "Geteilter Link",
    WFInput: extensionInputRef(),
  });
  actions.push(urls);

  const encoded = action("is.workflow.actions.urlencode", {
    CustomOutputName: "Kodierter Link",
    WFEncodeMode: "Encode",
    WFInput: outputRef(uuidOf(urls), "Geteilter Link"),
  });
  actions.push(encoded);

  const target = action("is.workflow.actions.url", {
    CustomOutputName: "Reyhan Import",
    WFURLActionURL: tokenString([
      `${base}/menu?import=`,
      { uuid: uuidOf(encoded), name: "Kodierter Link" },
    ]),
  });
  actions.push(target);

  actions.push(
    action("is.workflow.actions.openurl", {
      WFInput: outputRef(uuidOf(target), "Reyhan Import"),
    }),
  );

  return workflowEnvelope("An Reyhan senden", actions, {
    glyph: 61707, // square and arrow up
    color: 431817727, // teal
    inputClasses: ["WFURLContentItem", "WFStringContentItem"],
    types: ["ActionExtension"],
    hasInputVariables: true,
  });
}

export function shortcutPlistXml(cfg: ShortcutConfig): string {
  return plistXml(buildShortcutWorkflow(cfg));
}

// ---- signing -------------------------------------------------------------------

/**
 * Signs an unsigned shortcut plist with the macOS `shortcuts` CLI.
 * Set YAREN_SHORTCUT_UNSIGNED=1 to skip signing (tests): the input file is copied.
 */
export async function signShortcut(inputPath: string, outputPath: string): Promise<void> {
  if (process.env.YAREN_SHORTCUT_UNSIGNED === "1") {
    await copyFile(inputPath, outputPath);
    return;
  }
  await execFileAsync("shortcuts", [
    "sign",
    "--mode",
    "anyone",
    "--input",
    inputPath,
    "--output",
    outputPath,
  ]);
}

/** Builds the workflow plist in a temp dir, signs it, returns the signed file path. */
export async function buildSignedShortcut(
  cfg: ShortcutConfig,
  outPath: string,
): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "yaren-shortcut-"));
  try {
    // `shortcuts sign` only accepts .shortcut/.wflow inputs; a .plist name fails
    // with "isn't in the correct format".
    const input = join(dir, "unsigned.shortcut");
    await writeFile(input, shortcutPlistXml(cfg), "utf8");
    await signShortcut(input, outPath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ---- small generated workflows ---------------------------------------------------

function signingUnavailable(error: unknown): boolean {
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  const message = error instanceof Error ? error.message : String(error);
  return code === "ENOENT" || code === "ENOTDIR" || message.includes("signed into iCloud");
}

async function workflowShortcutBuffer(xml: string): Promise<Buffer> {
  if (process.env.YAREN_SHORTCUT_UNSIGNED === "1") return Buffer.from(xml, "utf8");
  const dir = await mkdtemp(join(tmpdir(), "yaren-shortcut-"));
  try {
    const input = join(dir, "unsigned.shortcut");
    const output = join(dir, "signed.shortcut");
    await writeFile(input, xml, "utf8");
    try {
      await signShortcut(input, output);
      return await readFile(output);
    } catch (error) {
      // Test machines often lack `shortcuts` or an iCloud session. Unsigned XML
      // keeps the download inspectable there; malformed-workflow signing errors still surface.
      if (signingUnavailable(error)) return Buffer.from(xml, "utf8");
      throw error;
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Builds "Yaren Timer.shortcut" (signed on macOS when possible). */
export async function buildTimerShortcut(): Promise<Buffer> {
  return workflowShortcutBuffer(plistXml(buildTimerWorkflow()));
}

/** Builds "An Reyhan senden.shortcut" for the iOS share sheet. */
export async function buildShareRecipeShortcut(baseUrl: string): Promise<Buffer> {
  return workflowShortcutBuffer(plistXml(buildShareRecipeWorkflow(baseUrl)));
}
