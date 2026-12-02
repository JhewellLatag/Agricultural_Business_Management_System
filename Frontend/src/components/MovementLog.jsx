// WBS 2.1.3 — Daily Stock Movement and End-of-Day Stock
// Assigned Member: Miguel Justin Javier

import { useEffect, useState } from 'react';
import { api } from '../services/api.js';
import DataTable from './DataTable.jsx';

export default function MovementLog({ dept }) {

  const [date, setDate] = useState(
    new Date().toISOString().slice(0, 10)
  );

  const [data, setData] = useState({
    rows: [],
    closing: []
  });

  const [error, setError] = useState('');

  // Get stock records based on selected date
  useEffect(() => {
    api.get(`/inventory/${dept}/movements?date=${date}`)
      .then((result) => {
        setData(result);
        setError('');
      })
      .catch((err) => setError(err.message));
  }, [dept, date]);

  const typeBadge = {
    in: 'badge-ok',
    out: 'badge-warn',
    spoilage: 'badge-bad'
  };

  return (
    <div className="card">

      <div
        className="row between"
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center'
        }}
      >
        <h3>Daily Stock Movement — Automatic</h3>

        <input
          type="date"
          style={{ width: 'auto' }}
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
      </div>

      <p className="view-note">
        Calculated automatically from stock receipts,
        POS sales, and spoilage.
      </p>

      {error && <p role="alert">{error}</p>}

      {/* Daily Stock Movement */}
      <DataTable
        empty="No movement on this day."
        rows={data.rows}
        columns={[
          {
            key: 'created_at',
            label: 'Time',
            render: (r) =>
              String(r.created_at || '')
                .slice(0, 19)
                .replace('T', ' ')
          },
          {
            key: 'name',
            label: 'Item'
          },
          {
            key: 'type',
            label: 'Type',
            render: (r) => (
              <span className={`badge ${typeBadge[r.type]}`}>
                {r.type}
              </span>
            )
          },
          {
            key: 'quantity',
            label: 'Quantity',
            render: (r) => `${r.quantity} ${r.unit}`
          },
          {
            key: 'note',
            label: 'Note'
          }
        ]}
      />

      {/* End-of-Day Stock */}
      <h3 style={{ marginTop: 24 }}>
        End-of-Day Stock
      </h3>

      <DataTable
        empty="No items."
        rows={data.closing}
        columns={[
          {
            key: 'name',
            label: 'Item'
          },
          {
            key: 'opening',
            label: 'Opening',
            render: (r) =>
              `${Number(r.opening)} ${r.unit}`
          },
          {
            key: 'stock_in',
            label: 'In',
            render: (r) =>
              `+${Number(r.stock_in)} ${r.unit}`
          },
          {
            key: 'stock_out',
            label: 'Out',
            render: (r) =>
              `-${Number(r.stock_out)} ${r.unit}`
          },
          {
            key: 'spoilage',
            label: 'Spoilage',
            render: (r) =>
              `-${Number(r.spoilage)} ${r.unit}`
          },
          {
            key: 'closing',
            label: 'Closing (auto)',
            render: (r) =>
              `${Number(r.closing)} ${r.unit}`
          }
        ]}
      />

    </div>
  );
}