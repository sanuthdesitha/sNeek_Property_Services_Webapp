import React from "react";
import { createRoot } from "react-dom/client";
import { ActionFab } from "@/components/v2/cleaner/job-stages/action-fab";

if (new URLSearchParams(location.search).get("mode") === "dark") document.documentElement.classList.add("dark");

function Fixture() {
  const api: any = {
    jobId: "job-1",
    locked: false,
    needsAcceptance: false,
    activeStage: 3,
    job: { jobType: "AIRBNB_TURNOVER", propertyId: "prop-1" },
    payload: { pilots: {} },
    laundryEnabled: false,
    ownStarted: true,
    hasStarted: true,
    propertyCode: "HARB1",
    load: () => {},
    setActiveStage: () => {},
  };
  return (
    <div
      data-skin="estate"
      data-portal-accent="cleaner"
      style={{ fontFamily: "Arial, sans-serif" }}
      className="estate-root min-h-screen bg-[hsl(var(--e-background))] p-3 text-[hsl(var(--e-foreground))] sm:p-6"
    >
      <main className="mx-auto max-w-4xl">
        <h1 className="e-display-sm">Synthetic Airbnb turnover</h1>
        <ActionFab api={api} />
      </main>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Fixture />);
