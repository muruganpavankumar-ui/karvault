/* KarVault entry point. The app is split into ES modules under js/
   (shared state/utilities, auth, cars, documents, expenses, groups,
   trips) with no build step; this file only boots it. */
import { boot } from "./js/auth.js?v=202612182000";

boot();
