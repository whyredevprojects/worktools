import { parseKind, type ResolvedKind, type Settings } from "../app/shared/kind";

/** A resolved kind from its stored form, for tests. */
export function kindOf(raw: unknown): ResolvedKind {
  const kind = parseKind(raw);
  if (!kind) throw new Error("not a valid kind");
  return kind;
}

/** Radios, a default, the mean. */
export const SIZE = kindOf({
  schema: 1,
  id: "size",
  title: "Size",
  prompt: "How big?",
  options: [
    { value: "s", label: "Small", weight: 1 },
    { value: "l", label: "Large", weight: 4 },
    { value: "unsure", label: "Not sure" },
  ],
  ballot: "radios",
  defaultValue: "unsure",
  visibility: "hidden",
  results: { layout: "per-person", stat: "mean" },
});

/** Cards with emoji, votes shown live, the mode. */
export const MOOD = kindOf({
  schema: 1,
  id: "mood",
  title: "Mood",
  prompt: "",
  options: [
    { value: "up", label: "Up", icon: "🟢" },
    { value: "down", label: "Down", icon: "🔴" },
  ],
  ballot: "cards",
  visibility: "live",
  results: { layout: "per-person", stat: "mode" },
});

/** The room writes the question and the options; optionally anonymous; results per option. */
export const POLL = kindOf({
  schema: 1,
  id: "poll",
  title: "Poll",
  prompt: "{question}",
  settings: [
    { key: "question", label: "Question", type: "text" },
    { key: "link", label: "Link", type: "url", optional: true, placeholder: "https://…" },
    { key: "choices", label: "Choice", type: "list", min: 2, max: 4 },
    { key: "secret", label: "Anonymous", type: "checkbox" },
  ],
  options: { fromSetting: "choices" },
  ballot: "radios",
  visibility: "hidden",
  anonymous: { whenSetting: "secret" },
  results: { layout: "per-option", stat: "mode" },
});
export const POLL_SETTINGS: Settings = { question: "Lunch?", choices: ["Pizza", "Sushi"] };

/** Closed by the server, never recorded; leads on to SIZE or MOOD. */
export const GATE = kindOf({
  schema: 1,
  id: "gate",
  title: "Gate",
  prompt: "Small?",
  options: [
    { value: "yes", label: "Yes" },
    { value: "no", label: "No" },
  ],
  ballot: "radios",
  visibility: "hidden",
  results: { layout: "per-person", stat: "none" },
  closeWhen: "all-answered",
  record: false,
  next: [{ when: { all: "yes" }, kind: SIZE }, { kind: MOOD }],
});

/**
 * Locked until someone starts its countdown; closes early once everyone is confident; no answer
 * counts as not confident (like plugins/confidence).
 */
export const CHECK = kindOf({
  schema: 1,
  id: "check",
  title: "Check",
  prompt: "Confident about {item}?",
  settings: [
    { key: "item", label: "Item name", type: "text" },
    { key: "ticket", label: "Ticket URL", type: "url", optional: true },
  ],
  options: [
    { value: "no", label: "Not confident" },
    { value: "yes", label: "Confident", icon: "✅" },
  ],
  ballot: "radios",
  defaultValue: "no",
  visibility: "hidden",
  results: { layout: "per-person", stat: "mode" },
  closeWhen: { all: "yes" },
  timer: { seconds: 60 },
});
export const CHECK_SETTINGS: Settings = { item: "Login page" };

const sceneBase = {
  schema: 1,
  ballot: "radios",
  visibility: "live",
  results: { layout: "per-person", stat: "none" },
} as const;

/**
 * A small game (docs/planning-poker/scripted-kinds.md): the root rolls a die; most chose to open
 * the door: gold + roll, on to the chest (an autostart countdown), then the end. Else: HP − 1,
 * game over.
 */
export const GAME = kindOf({
  ...sceneBase,
  id: "quest",
  title: "Quest",
  prompt: "HP {hp}, gold {gold}. A door.",
  options: [
    { value: "q-go", label: "Open it" },
    { value: "q-run", label: "Run" },
  ],
  closeWhen: "all-answered",
  script: {
    vars: { hp: 3, gold: 0 },
    roll: 6,
    rules: [
      { when: { top: "q-go" }, set: [["gold", "+", "roll"]], goto: "chest" },
      { set: [["hp", "-", 1]] },
    ],
    scenes: [
      {
        ...sceneBase,
        id: "chest",
        title: "Chest",
        prompt: "You rolled {roll}. A chest!",
        options: [
          { value: "c-take", label: "Take it" },
          { value: "c-leave", label: "Leave it" },
        ],
        closeWhen: "all-answered",
        timer: { seconds: 5, autostart: true },
        script: { rules: [{ goto: "end" }] },
      },
      {
        ...sceneBase,
        id: "end",
        title: "The end",
        prompt: "The end. Gold {gold}.",
        options: [
          { value: "e-yay", label: "Yay" },
          { value: "e-meh", label: "Meh" },
        ],
      },
    ],
  },
});
