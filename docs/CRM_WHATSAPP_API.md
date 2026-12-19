# Apple Interiors CRM — WhatsApp Integration API

External REST API for connecting WhatsApp automation (n8n, Zapier, Make, Wati, Interakt, AiSensy, Meta Cloud API, or custom bots) to the Apple Interiors CRM.

---

## 1. Base URL & Environments

- **Production Base URL:** `https://app.appleinteriors.in/api/integrations/crm`
- **Local Development URL:** `http://localhost:3000/api/integrations/crm`
- **Content Type:** `application/json`

> **Server Setup:** Ensure `CRM_API_KEY` is set in `.env.local` (local) and in **Vercel → Project Settings → Environment Variables** (production).

---

## 2. Authentication

Every request must include `CRM_API_KEY` in **either** of these headers:

| Header | Format |
| :--- | :--- |
| `x-api-key` | `x-api-key: <CRM_API_KEY>` |
| `Authorization` | `Authorization: Bearer <CRM_API_KEY>` |

---

## 3. Lead Object & Field Reference

| Field | Type | Required on Create | Description |
| :--- | :--- | :--- | :--- |
| `id` | `string (uuid)` | Auto-generated | Unique lead ID |
| `ref_no` | `string` | Auto-generated | Sequential ref, e.g. `AI/QTN/2026/308` |
| `created_date` | `string (YYYY-MM-DD)` | No (defaults to today) | Lead creation date |
| `client_name` | `string` | Yes (or `phone`) | Client full name (alias `name` also accepted) |
| `phone` | `string` | Yes (or `client_name`) | Client phone / WhatsApp number |
| `site_project` | `string` | No | Project / apartment / site name |
| `area_sqft` | `number` | No (default `0`) | Area in sq.ft. |
| `quote_value` | `number` | No (default `0`) | Quoted amount in INR |
| `approved_value` | `number` | No (default `0`) | Approved amount in INR |
| `status` | `string` | No (default `Draft`) | `Draft`, `Sent`, `Follow-up`, `Approved`, `Rejected`, `On Hold` |
| `branch` | `string` | No (default `Kukatpally`) | `Kukatpally` or `AS Rao Nagar` |
| `assigned_by` | `string` | No (default `WhatsApp Automation`) | Lead source / owner |
| `follow_up_1` | `string` | No | First follow-up note / date |
| `follow_up_2` | `string` | No | Second follow-up note / date |
| `follow_up_3` | `string` | No | Third follow-up note / date |
| `remarks` | `string` | No | Notes / WhatsApp conversation summary |
| `floor_plan_url` | `string \| null` | Read-only here | Uploaded floor plan URL (if any) |
| `floor_plan_name` | `string \| null` | Read-only here | Uploaded floor plan filename |
| `latest_quotation_id` | `string \| null` | Read-only | Latest linked quotation UUID |
| `quote_version` | `number \| null` | Read-only | Latest linked quotation version |
| `created_at` | `string (ISO)` | Read-only | Record creation timestamp |
| `updated_at` | `string (ISO)` | Read-only | Last update timestamp |

---

## 4. Endpoints

### A. List / Lookup Leads — `GET`

**URL:** `https://app.appleinteriors.in/api/integrations/crm`

Use this to check if a WhatsApp sender already exists in the CRM or to list leads.

**Query Parameters (at least one of `phone`, `ref_no`, or `id` is required):**
- `phone` — Matches last 10 digits automatically (e.g. `?phone=9876543210` or `?phone=%2B919876543210`)
- `ref_no` — Exact reference number (e.g. `?ref_no=AI/QTN/2026/308`)
- `id` — Exact lead UUID
- `branch` — Optional filter: `Kukatpally` or `AS Rao Nagar`
- `status` — Optional filter: `Draft`, `Sent`, `Follow-up`, `Approved`, `Rejected`, or `On Hold`
- `limit` — Max records to return (default `50`, max `200`)
- `offset` — Pagination offset (default `0`)

**Example (`curl`):**
```bash
curl -X GET "https://app.appleinteriors.in/api/integrations/crm?phone=9876543210" \
  -H "x-api-key: <CRM_API_KEY>"
```

**Response (`200 OK`):**
```json
{
  "success": true,
  "count": 1,
  "data": [
    {
      "id": "f62e81d2-3722-4ec5-857e-517555e114d5",
      "ref_no": "AI/QTN/2026/307",
      "created_date": "2026-12-18",
      "client_name": "Ramesh Kumar",
      "phone": "+919876543210",
      "site_project": "My Home Bhooja, Flat 1204",
      "area_sqft": 1850,
      "quote_value": 0,
      "approved_value": 0,
      "status": "Draft",
      "branch": "Kukatpally",
      "assigned_by": "WhatsApp Automation",
      "follow_up_1": "",
      "follow_up_2": "",
      "follow_up_3": "",
      "remarks": "WhatsApp inquiry for 3BHK interiors",
      "floor_plan_url": null,
      "floor_plan_name": null,
      "latest_quotation_id": null,
      "quote_version": null,
      "created_at": "2026-12-18T02:10:00.000Z",
      "updated_at": "2026-12-18T02:10:00.000Z"
    }
  ]
}
```

---

### B. Create a New Lead — `POST`

**URL:** `https://app.appleinteriors.in/api/integrations/crm`

Creates a new lead in the CRM and sends a notification to the branch admins.

**Example (`curl`):**
```bash
curl -X POST "https://app.appleinteriors.in/api/integrations/crm" \
  -H "Content-Type: application/json" \
  -H "x-api-key: <CRM_API_KEY>" \
  -d '{
    "client_name": "Ramesh Kumar",
    "phone": "+919876543210",
    "site_project": "My Home Bhooja, Flat 1204",
    "area_sqft": 1850,
    "branch": "Kukatpally",
    "status": "Draft",
    "assigned_by": "WhatsApp Automation",
    "remarks": "WhatsApp inquiry for 3BHK interiors"
  }'
```

**Response (`201 Created`):**
```json
{
  "success": true,
  "data": {
    "id": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
    "ref_no": "AI/QTN/2026/308",
    "created_date": "2026-12-18",
    "client_name": "Ramesh Kumar",
    "phone": "+919876543210",
    "site_project": "My Home Bhooja, Flat 1204",
    "area_sqft": 1850,
    "quote_value": 0,
    "approved_value": 0,
    "status": "Draft",
    "branch": "Kukatpally",
    "assigned_by": "WhatsApp Automation",
    "remarks": "WhatsApp inquiry for 3BHK interiors"
  }
}
```

---

### C. Update an Existing Lead — `PATCH` or `PUT`

**URL:** `https://app.appleinteriors.in/api/integrations/crm`

Updates an existing lead. Identify the lead using `id`, `ref_no`, or `phone` (when using `phone`, the most recent matching lead is updated).

**Updatable Fields:**  
`client_name`, `phone`, `site_project`, `area_sqft`, `quote_value`, `status`, `approved_value`, `assigned_by`, `follow_up_1`, `follow_up_2`, `follow_up_3`, `remarks`, `branch`

**Example (`curl`):**
```bash
curl -X PATCH "https://app.appleinteriors.in/api/integrations/crm" \
  -H "Content-Type: application/json" \
  -H "x-api-key: <CRM_API_KEY>" \
  -d '{
    "phone": "9876543210",
    "status": "Follow-up",
    "follow_up_1": "2026-12-19 - Site visit scheduled at 4 PM",
    "remarks": "Confirmed via WhatsApp bot"
  }'
```

**Response (`200 OK`):**
```json
{
  "success": true,
  "data": {
    "id": "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
    "ref_no": "AI/QTN/2026/308",
    "status": "Follow-up",
    "follow_up_1": "2026-12-19 - Site visit scheduled at 4 PM",
    "remarks": "Confirmed via WhatsApp bot"
  }
}
```

---

## 5. Error Responses

All errors return `{ "success": false, "error": "<message>" }`:

| HTTP Status | Meaning |
| :--- | :--- |
| `400` | Missing required fields, invalid JSON, invalid `status`/`branch`, or setting `Approved` with `₹0` value |
| `401` | Missing or invalid `x-api-key` / `Authorization: Bearer` header |
| `404` | Lead not found (on `PATCH`/`PUT`) |
| `500` | Database or internal server error |
| `503` | `CRM_API_KEY` environment variable not configured on the server |
