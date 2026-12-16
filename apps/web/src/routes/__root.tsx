import { Outlet, createRootRouteWithContext } from "@tanstack/react-router";
import "../index.css";

export interface RouterAppContext {}

export const Route = createRootRouteWithContext<RouterAppContext>()({
  component: Outlet,
});
