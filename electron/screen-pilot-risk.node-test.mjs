import assert from "node:assert/strict";
import { test } from "node:test";
import { parseLine } from "./screen-pilot-commands.mjs";
import { riskOf } from "./screen-pilot-risk.mjs";

const at = (line, place = {}) => riskOf(parseLine(line), { app: "Safari", title: "", ...place });

test("pressing something that sends, pays or deletes asks first", () => {
  for (const label of ["Enviar", "Pagar ahora", "Eliminar", "Delete", "Comprar"]) assert.equal(at("click #1", { elementLabel: label }), "ask", label);
  assert.equal(at("double 10 20", { elementLabel: "Send" }), "ask");
});

test("return in a chat or mail app asks first", () => {
  for (const app of ["Mail", "WhatsApp", "Mensajes"]) assert.equal(at("press return", { app }), "ask", app);
  assert.equal(at("press cmd+return", { app: "Mail" }), "ask");
  assert.equal(at("press return", { app: "TextEdit" }), "ok");
});

test("typing into a password field asks first", () => {
  assert.equal(at('type "x"', { elementRole: "AXSecureTextField" }), "ask");
  assert.equal(at('type "x"', { elementRole: "password text" }), "ask");
  assert.equal(at('type "x"', { elementRole: "PasswordBox" }), "ask");
  assert.equal(at('type "x"', { elementRole: "AXTextField" }), "ok");
});

test("harmless orders go ahead", () => {
  assert.equal(at("click #1", { elementLabel: "Abrir" }), "ok");
  for (const line of ["wait 1", 'say "voy"', "done", "scroll down 2"]) assert.equal(at(line), "ok", line);
});
