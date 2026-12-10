// Vote types and official file addresses, kept free of the XML library so the free-plan Worker stays small.

export interface MemberVote {
  memberId: string; // bioguide for House; LIS id for Senate (mapped to bioguide later)
  position: string;
  name: string;
  party: string;
  state: string;
}

export interface RollCall {
  voteId: string;
  chamber: "house" | "senate";
  congress: number;
  session: number;
  rollNumber: number;
  voteDate: string | null;
  question: string;
  voteType: string;
  result: string;
  description: string;
  billId: string | null;
  yea: number | null;
  nay: number | null;
  present: number | null;
  notVoting: number | null;
  sourceUrl: string;
  members: MemberVote[];
}

export function houseRollUrl(year: number, roll: number): string {
  return `https://clerk.house.gov/evs/${year}/roll${String(roll).padStart(3, "0")}.xml`;
}

export function senateVoteUrl(congress: number, session: number, n: number): string {
  return `https://www.senate.gov/legislative/LIS/roll_call_votes/vote${congress}${session}/vote_${congress}_${session}_${String(n).padStart(5, "0")}.xml`;
}

export function senateMenuUrl(congress: number, session: number): string {
  return `https://www.senate.gov/legislative/LIS/roll_call_lists/vote_menu_${congress}_${session}.xml`;
}

