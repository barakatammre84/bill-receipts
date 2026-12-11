// "My Values": the issues and organizations a person picks, kept only on this device (localStorage).
// Nothing here is sent to our server.
const ISSUES = 'values:issues', ORGS = 'values:orgs';
const read = (k) => { try { const v = JSON.parse(localStorage.getItem(k) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full or blocked */ } };
export const getIssues = () => read(ISSUES);
export const getOrgs = () => read(ORGS);
export const setIssues = (list) => write(ISSUES, [...new Set(list)]);
export const toggleOrg = (slug) => { const l = getOrgs(); const on = !l.includes(slug); write(ORGS, on ? [...l, slug] : l.filter((s) => s !== slug)); return on; };
export const hasOrg = (slug) => getOrgs().includes(slug);
export const clearValues = () => { try { localStorage.removeItem(ISSUES); localStorage.removeItem(ORGS); } catch { /* ignore */ } };
