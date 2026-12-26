import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { createMessageList } from "../public/message-list.js";

function setup() {
  const instance = new JSDOM("<div id='messages'></div>");
  globalThis.document = instance.window.document;
  const container = instance.window.document.getElementById("messages");
  const createMessage = (role, text) => {
    const el = instance.window.document.createElement("article");
    el.dataset.role = role;
    el.textContent = text;
    return el;
  };
  const list = createMessageList(container, createMessage, "WELCOME");
  return { instance, container, list };
}
const m = (role, text) => ({ role, text });
function teardown(instance) {
  instance.window.close();
  delete globalThis.document;
}

test("welcome shows when empty, disappears on the first message, and repeat polls change nothing", () => {
  const { instance, container, list } = setup();
  assert.equal(list.sync([], ""), true);
  assert.equal(container.children.length, 1);
  assert.equal(container.children[0].textContent, "WELCOME");
  assert.equal(list.sync([], ""), false, "identical poll reports no change");
  assert.equal(list.sync([m("user", "hi")], ""), true);
  assert.equal(container.children.length, 1);
  assert.equal(container.children[0].textContent, "hi");
  teardown(instance);
});

test("new messages append without recreating existing nodes; the draft is a single replaceable node", () => {
  const { instance, container, list } = setup();
  list.sync([m("user", "hi")], "");
  const firstNode = container.children[0];
  list.sync([m("user", "hi"), m("assistant", "answer")], "par");
  assert.equal(container.children[0], firstNode, "existing message node is reused, not rebuilt");
  assert.equal(container.children.length, 3, "appended message plus one draft node");
  const draftNode = container.children[2];
  assert.equal(draftNode.textContent, "par");
  list.sync([m("user", "hi"), m("assistant", "answer")], "partial");
  assert.equal(container.children[0], firstNode, "still reused on the next poll");
  assert.equal(container.children.length, 3, "draft is replaced, never duplicated");
  assert.notEqual(container.children[2], draftNode);
  assert.equal(container.children[2].textContent, "partial");
  // message_end: the full message arrives and the draft clears.
  list.sync([m("user", "hi"), m("assistant", "answer"), m("assistant", "partial done")], "");
  assert.equal(container.children.length, 3);
  assert.equal(container.children[0], firstNode);
  assert.equal(container.children[2].textContent, "partial done");
  teardown(instance);
});

test("a sliding history window triggers a full rebuild", () => {
  const { instance, container, list } = setup();
  list.sync([m("user", "a"), m("assistant", "b")], "");
  const oldFirst = container.children[0];
  assert.equal(list.sync([m("assistant", "b"), m("user", "c")], ""), true);
  assert.notEqual(container.children[0], oldFirst, "nodes were rebuilt");
  assert.equal(container.children.length, 2);
  assert.equal(container.children[0].textContent, "b");
  teardown(instance);
});

test("identical polls report no change and keep the DOM untouched", () => {
  const { instance, container, list } = setup();
  list.sync([m("user", "a")], "dr");
  const nodes = [...container.children];
  assert.equal(list.sync([m("user", "a")], "dr"), false);
  assert.deepEqual([...container.children], nodes);
  teardown(instance);
});

test("a full rebuild cleans up chart plots", () => {
  const { instance, container, list } = setup();
  list.sync([m("assistant", "one")], "");
  const stale = instance.window.document.createElement("div");
  stale.className = "chart";
  let cleaned = 0;
  stale._plotCleanup = () => { cleaned++; };
  container.append(stale);
  list.sync([m("user", "x"), m("assistant", "y")], "");
  assert.equal(cleaned, 1, "plot cleanup ran before replaceChildren");
  assert.equal(container.querySelectorAll(".chart").length, 0);
  teardown(instance);
});
