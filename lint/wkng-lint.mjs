// Oxlint has no built-in rule for these.
const leakedRender = {
  meta: { type: "problem", messages: { leaked: "Write `{x ? <Y /> : null}`. With `&&`, a 0 or NaN shows up on the page." } },
  create: context => ({
    "JSXExpressionContainer > LogicalExpression[operator='&&']"(node) {
      // `title={on && "x"}` is a value, not something to render.
      const inMarkup = ["JSXElement", "JSXFragment"].includes(node.parent.parent.type);
      const isBoolean = (node.left.type === "UnaryExpression" && node.left.operator === "!")
        || (node.left.type === "BinaryExpression" && /^([<>]=?|[!=]==?|in|instanceof)$/.test(node.left.operator));
      if (inMarkup && !isBoolean) context.report({ node, messageId: "leaked" });
    },
  }),
};

/** A catch counts as handled when it throws, calls something or uses the error. */
const silentCatch = {
  meta: { type: "problem", messages: { silent: "Log the error, throw it again or handle it. This catch hides it." } },
  create(context) {
    const open = [];
    const handled = () => { if (open.length) open.at(-1).handled = true; };
    return {
      CatchClause(node) { open.push({ param: node.param, handled: false }); },
      ThrowStatement: handled,
      CallExpression: handled,
      Identifier(node) {
        const param = open.at(-1)?.param;
        if (param && node !== param && node.name === param.name) handled();
      },
      "CatchClause:exit"(node) {
        if (!open.pop().handled) context.report({ node, messageId: "silent" });
      },
    };
  },
};

// A method called `delay` can be anything: only the plain functions count.
const WAITS = new Set(["sleep", "delay"]);
const nameOf = callee => callee.type === "MemberExpression" ? callee.property.name : callee.name;

/** For test files. Fake timers are fine: they call no setTimeout inside a new Promise. */
const timedWait = {
  meta: { type: "problem", messages: { timed: "Wait for what the test needs to see, not for a duration. A fixed wait fails now and then on a busy machine." } },
  create(context) {
    let promises = 0;
    const isPromise = node => node.callee.type === "Identifier" && node.callee.name === "Promise";
    return {
      NewExpression(node) { if (isPromise(node)) promises++; },
      "NewExpression:exit"(node) { if (isPromise(node)) promises--; },
      CallExpression(node) {
        const name = nameOf(node.callee);
        if (WAITS.has(node.callee.name) || name === "waitForTimeout" || (name === "setTimeout" && promises)) context.report({ node, messageId: "timed" });
      },
    };
  },
};

/** `companyId: string` accepts the id of a user too. */
const brandedIds = {
  meta: { type: "problem", messages: { plain: "Give `{{name}}` its own id type, so that the id of something else does not fit." } },
  create(context) {
    const check = (node, name, annotation) => {
      if (/(^i|I)d$/.test(name ?? "") && annotation?.typeAnnotation.type === "TSStringKeyword") context.report({ node, messageId: "plain", data: { name } });
    };
    return {
      Identifier(node) { check(node, node.name, node.typeAnnotation); },
      TSPropertySignature(node) { check(node, node.key.name, node.typeAnnotation); },
    };
  },
};

export default {
  meta: { name: "wkng" },
  rules: { "no-leaked-render": leakedRender, "no-silent-catch": silentCatch, "no-timed-wait": timedWait, "branded-ids": brandedIds },
};
