// Wasender removed; Meta WhatsApp Cloud API integration will be wired here later.

async function notConfigured(): Promise<boolean> {
  return false;
}

export async function sendTaskWhatsAppNotification(
  _phoneNumber: string,
  _taskTitle: string,
  _projectName?: string,
  _status?: string,
  _link?: string
): Promise<boolean> {
  return notConfigured();
}

export async function sendProjectWhatsAppNotification(
  _phoneNumber: string,
  _projectName: string,
  _updateType: 'created' | 'updated' | 'completed'
): Promise<boolean> {
  return notConfigured();
}

export async function sendSnagWhatsAppNotification(
  _phoneNumber: string,
  _description: string,
  _projectName: string,
  _status: string
): Promise<boolean> {
  return notConfigured();
}

export async function sendProposalWhatsAppNotification(
  _phoneNumber: string,
  _proposalTitle: string,
  _projectName: string,
  _status: string
): Promise<boolean> {
  return notConfigured();
}

export async function sendInvoiceWhatsAppNotification(
  _phoneNumber: string,
  _invoiceNumber: string,
  _projectName: string,
  _status: string,
  _amount?: number
): Promise<boolean> {
  return notConfigured();
}

export async function sendCustomWhatsAppNotification(
  _phoneNumber: string,
  _message: string
): Promise<boolean> {
  return notConfigured();
}

export async function sendDPRWhatsAppNotification(
  _phoneNumber: string,
  _pdfUrl: string,
  _projectName: string,
  _date: string
): Promise<boolean> {
  return notConfigured();
}

export async function sendCRMQuotationWhatsAppNotification(
  _phoneNumber: string,
  _clientName: string,
  _refNo: string,
  _quoteValue: number,
  _siteProject?: string,
  _quotationUrl?: string
): Promise<boolean> {
  return notConfigured();
}

export async function sendCRMFollowUpWhatsAppNotification(
  _phoneNumber: string,
  _clientName: string,
  _refNo: string,
  _remarks?: string,
  _siteProject?: string
): Promise<boolean> {
  return notConfigured();
}
