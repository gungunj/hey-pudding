import type { Profile } from "@agent-runtime/pi/models";

const retired = new WeakSet<Profile>();

// An import can finish after Settings has replaced its profile.
export function retireWikiProfile(profile: Profile) {
  retired.add(profile);
}

export function wikiEnabled(profile?: Profile): profile is Profile {
  return (
    !!profile &&
    !retired.has(profile) &&
    profile.provider !== "demo" &&
    !!profile.model.trim()
  );
}

export function automaticWiki(profile?: Profile): profile is Profile {
  return (
    wikiEnabled(profile) &&
    (profile.provider === "ollama" || profile.autoWiki === true)
  );
}
