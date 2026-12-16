// The participant's page loads each game's screen only when it is opened (frontend/features/member/game-screens.tsx).
// Static rendering in tests cannot wait for that, so this loads every screen in advance and gives the module back with
// screens that render at once. `overrides` are passed to every game module (stubs, a hook harness's React).
const React = require('react');
const loadTs = require('./load-ts.cjs');

module.exports = async function syncGameScreens(overrides = {}) {
  const pending = [];
  const react = { ...(overrides.react || React),
    Suspense: ({ children }) => children,
    lazy(factory) {
      let Screen = null;
      pending.push(factory().then((loaded) => { Screen = loaded.default; }));
      return function Loaded(props) { return Screen ? React.createElement(Screen, props) : null; };
    },
  };
  // The module makes its lazy screens when it loads; here each starts loading at once.
  const screens = loadTs('frontend/features/member/game-screens.tsx', { ...overrides, react });
  await Promise.all(pending);
  return screens;
};
