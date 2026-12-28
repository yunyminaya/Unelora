import { describe, expect, it } from "vitest";

import { fittingSkill, SKILL_RECALL_MAX_CHARS, SkillRecall } from "./skill-recall.ts";

const skillRecall = (skills: Parameters<SkillRecall["for"]>[1], message: string, read: (name: string) => string | null) => new SkillRecall().for("t", skills, message, read);

const skills = [
  { name: "weekly-invoice", description: "Use when writing the weekly invoice for a client.", enabled: true },
  { name: "product-video", description: "Use when making a short product video for Instagram reels.", enabled: true },
  { name: "tax-report", description: "Use when preparing the quarterly tax report.", enabled: false },
];

describe("skill recall", () => {
  it("picks the skill whose name the message shares, or two words of its description", () => {
    expect(fittingSkill(skills, "Prepare this week's invoice for Acme")?.name).toBe("weekly-invoice");
    expect(fittingSkill(skills, "Make a reel for instagram about the new lamp")?.name).toBe("product-video");
    expect(fittingSkill(skills, "Make something short")).toBeNull();
    expect(fittingSkill(skills, "hola")).toBeNull();
  });

  it("picks a skill that names the same subjects in other words, in Spanish or English", () => {
    const owned = [
      { name: "cobrar-facturas", description: "Reclamar pagos atrasados a los clientes", enabled: true },
      { name: "video-ads", description: "Crear anuncios de video para redes", enabled: true },
    ];
    expect(fittingSkill(owned, "que me paguen lo que me deben")?.name).toBe("cobrar-facturas");
    expect(fittingSkill(owned, "haz un comercial para TikTok")?.name).toBe("video-ads");
    expect(fittingSkill([{ name: "chase-late-payers", description: "Send reminders for unpaid invoices", enabled: true }], "recuérdale a los que no han pagado")?.name).toBe("chase-late-payers");
    expect(fittingSkill(owned, "mi cliente quiere una página")).toBeNull();
    expect(fittingSkill(owned, "¿cuánto pagué de luz?")).toBeNull();
  });

  it("picks a skill by the subject of its name alone, and never by the hour of a remark", () => {
    const collect = { name: "cobrar-facturas", description: "Cobrar facturas atrasadas a clientes", enabled: true };
    expect(fittingSkill([collect], "que me paguen lo que me deben")).toBe(collect);
    expect(fittingSkill([collect], "el cliente llamó tarde")).toBeNull();
    expect(fittingSkill([collect], "nos vemos esta tarde con el cliente")).toBeNull();
  });

  it("never picks a switched-off skill", () => {
    expect(fittingSkill(skills, "quarterly tax report please")).toBeNull();
  });

  it("puts the skill in front of the message as the bot's own reference, cut to size", () => {
    const text = skillRecall(skills, "the weekly invoice", (name) => (name === "weekly-invoice" ? "# Weekly invoice\n1. Use the template." : null));
    expect(text).toContain('"weekly-invoice"');
    expect(text).toContain("1. Use the template.");
    expect(text).toContain("not the person's");
    expect(skillRecall(skills, "the weekly invoice", () => null)).toBe("");
    expect(skillRecall(skills, "nothing here fits", () => "x")).toBe("");
    const long = skillRecall(skills, "weekly invoice", () => "a".repeat(SKILL_RECALL_MAX_CHARS + 500));
    expect(long.length).toBeLessThan(SKILL_RECALL_MAX_CHARS + 600);
    expect(long).toContain("(cut;");
  });

  it("sends a skill whole once per conversation, then names it in one line", () => {
    const recall = new SkillRecall();
    const read = () => "# Weekly invoice\n1. Use the template.";
    expect(recall.for("t1", skills, "weekly invoice", read)).toContain("1. Use the template.");
    const again = recall.for("t1", skills, "the weekly invoice again", read);
    expect(again).not.toContain("1. Use the template.");
    expect(again).toContain('"weekly-invoice"');
    expect(recall.for("t2", skills, "weekly invoice", read)).toContain("1. Use the template.");
    recall.for("t1", skills, "a reel for instagram", () => "video steps");
    expect(recall.for("t1", skills, "weekly invoice", read)).toContain("1. Use the template.");
  });
});
