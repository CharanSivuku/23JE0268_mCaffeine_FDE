const LABEL = { poNumber: 'PO number', poDate: 'PO date', vendorName: 'vendor', documentTotalPaise: 'PO total' };
const REASON = {
  no_text_layer: 'it has no text layer (scan or image)',
  garbled_text: 'its text layer is garbled',
  not_a_po: 'no PO fields could be identified',
  parse_error: 'the file could not be opened for reading',
};

/** How the header got its values: read from the PDF (and which were edited) or typed by hand. */
export default function ExtractionSummary({ extraction: e }) {
  const list = (keys) => keys.map((k) => LABEL[k] ?? k).join(', ');
  return (
    <p className="extraction-summary muted small">
      {e.status === 'unreadable' ? (
        <>Extraction: manual entry. The PDF could not be read automatically because {REASON[e.reason] ?? 'it was unreadable'}, and OCR did not give a reliable result.</>
      ) : (
        <>
          Extraction: <strong>{e.method === 'ocr' ? `OCR of a scanned image (confidence ${e.ocrConfidence ?? '?'}%)` : 'text layer'}</strong> · read {e.fieldsRead.length} of 4 fields ({list(e.fieldsRead)})
          {e.editedFields.length ? <> · changed by hand afterwards: {list(e.editedFields)}</> : ' · none changed by hand'}
          {' · '}
          {e.lineItemsRead ? `${e.lineItemsRead} line item${e.lineItemsRead > 1 ? 's' : ''} read${e.lineItemsEdited ? ', edited afterwards' : ', unchanged'}` : 'no line items read'}
        </>
      )}
    </p>
  );
}
