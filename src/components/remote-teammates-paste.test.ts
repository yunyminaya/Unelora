import { describe, expect, it } from "vitest";

import { pastedTeammates } from "./RemoteTeammatesSettings";

describe("a pasted list of teammates", () => {
  it("reads one bot per line and skips blank lines", () => {
    expect(pastedTeammates("Sales, https://vps1.example.com/hooks/api/bots/s/messages, bak_aaaaaaaaaaaaaaaa\n\n  Support ,https://vps2.example.com/hooks/api/bots/t/messages,bak_bbbbbbbbbbbbbbbb  \r\n")).toEqual({ teammates: [
      { name: "Sales", address: "https://vps1.example.com/hooks/api/bots/s/messages", key: "bak_aaaaaaaaaaaaaaaa" },
      { name: "Support", address: "https://vps2.example.com/hooks/api/bots/t/messages", key: "bak_bbbbbbbbbbbbbbbb" },
    ] });
  });

  it("names the first line that is not name, address, key", () => {
    expect(pastedTeammates("A, https://a.example.com/hooks/api/bots/a/messages, bak_aaaaaaaaaaaaaaaa\nB, https://b.example.com")).toEqual({ badLine: 2 });
    expect(pastedTeammates("A, , bak_x")).toEqual({ badLine: 1 });
    expect(pastedTeammates("a,b,c,d")).toEqual({ badLine: 1 });
  });
});
