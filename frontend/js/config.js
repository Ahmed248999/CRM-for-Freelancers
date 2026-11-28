// Static runtime API endpoint configuration (zero inline scripts).
// Local Express (server.js) uses same-origin relative URLs ('').
// setup-floci.sh writes the deployed Floci API Gateway base URL into a staged
// copy of this file before syncing to Amazon S3.

export const API_BASE = '';
