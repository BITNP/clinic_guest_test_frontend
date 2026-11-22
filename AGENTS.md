# clinic_guest_test_frontend

## Project

This is the guest-facing Vue 3 frontend for browser stress tests. The Vite base
path is `/test/`, and that deployment contract must remain intact.

## Visual Design

- Follow the design language of `../clinic_admin_frontend` for typography,
  spacing, color, component styling, information density, and responsive
  behavior.
- Inspect the relevant admin frontend views and components before introducing
  new visual patterns.
- Reuse the admin frontend's established component vocabulary and interaction
  patterns where practical, but do not copy admin-only navigation, permissions,
  data, or business flows into the guest application.
- Prefer the existing admin theme and Naive UI conventions when a matching
  component is needed.
- Keep guest-facing copy in Chinese unless a requirement explicitly says
  otherwise.

## Routing And Assets

- Use Vite's base-aware asset handling. Do not hardcode runtime URLs at the site
  root or assume the application is served from `/`.
- The development entry point is `http://localhost:5173/test/`.
- Build output must continue to work when the application is mounted under
  `/test/`.

## Verification

Run the relevant checks before finishing:

```sh
npm run type-check
npm run build
```

Inspect the built `index.html` when changing Vite configuration, public assets,
or routing to confirm generated resources remain under `/test/`.
