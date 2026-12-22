import { useState } from "react";
import { DEFAULT_GRILL } from "../skill-thread";

export function useGrillMode() {
  const [withDocs, setWithDocs] = useState(DEFAULT_GRILL === "grill-with-docs");
  return { withDocs, setWithDocs, skill: withDocs ? "grill-with-docs" as const : "grill-me" as const };
}
