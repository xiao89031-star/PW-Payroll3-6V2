import React from 'react';
import { Language } from '../types';
import { translations } from '../i18n/translations';
import {
  BookOpen,
  X,
  Users,
  FileSpreadsheet,
  CheckCircle2,
  Calendar,
  ShieldCheck,
  Send,
  HelpCircle,
} from 'lucide-react';

interface HelpManualModalProps {
  language: Language;
  onClose: () => void;
}

export const HelpManualModal: React.FC<HelpManualModalProps> = ({ language, onClose }) => {
  const t = translations[language];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/65 backdrop-blur-xs">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-2xl w-full max-h-[90vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 bg-slate-900 text-white flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <BookOpen className="w-5 h-5 text-blue-400" />
            <div>
              <h3 className="font-bold text-base">HR Non-Technical User Manual</h3>
              <p className="text-xs text-slate-400">Step-by-step guide to operating the Salary CMS without coding</p>
            </div>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-white transition">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6 overflow-y-auto space-y-6 text-xs text-slate-700 leading-relaxed">
          {/* Step 1: Employee Directory & Telegram Chat ID */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
            <div className="flex items-center gap-2 font-bold text-slate-900 text-sm mb-2">
              <Users className="w-4 h-4 text-blue-600" />
              <span>Step 1: Set Up Employee Records & Telegram Chat IDs</span>
            </div>
            <p className="mb-2">
              Before importing payroll, register your team in the <strong>Employee Directory</strong> tab.
            </p>
            <ul className="list-disc pl-5 space-y-1 text-slate-600">
              <li>
                <strong>Employee ID:</strong> A unique business identifier (e.g., <code className="font-mono bg-white px-1 py-0.5 rounded border">EMP001</code>).
              </li>
              <li>
                <strong>Employee Name:</strong> Supports Khmer Unicode (សុខា), Chinese (李伟), and English.
              </li>
              <li>
                <strong>Telegram Chat ID:</strong> HR manually enters the employee's numeric Telegram Chat ID (e.g., <code className="font-mono bg-white px-1 py-0.5 rounded border">542109876</code>). This links their account safely.
              </li>
              <li>
                <strong>ABA Banking:</strong> Store account numbers and names for cross-verification.
              </li>
            </ul>
          </div>

          {/* Step 2: Excel Salary Sheet Structure (Cols B to AC) */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
            <div className="flex items-center gap-2 font-bold text-slate-900 text-sm mb-2">
              <FileSpreadsheet className="w-4 h-4 text-emerald-600" />
              <span>Step 2: Prepare or Download the Excel Salary Sheet</span>
            </div>
            <p className="mb-2">
              The system reads columns <strong>B through AC</strong> from your Excel spreadsheet:
            </p>
            <ul className="list-disc pl-5 space-y-1 text-slate-600">
              <li>
                Download the built-in sample template directly inside the <strong>Upload Excel</strong> modal.
              </li>
              <li>
                <strong>Empty cells:</strong> Left empty and hidden in individual salary slips to keep them clean.
              </li>
              <li>
                <strong>Explicit Zero ($0.00):</strong> Preserved and displayed accurately.
              </li>
              <li>
                <strong>Decimals & USD:</strong> Preserved with 2 decimal places (e.g. $1,250.50).
              </li>
            </ul>
          </div>

          {/* Step 3: Monthly Payroll & Verification */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
            <div className="flex items-center gap-2 font-bold text-slate-900 text-sm mb-2">
              <Calendar className="w-4 h-4 text-indigo-600" />
              <span>Step 3: Upload, Preview & Verify Monthly Payroll</span>
            </div>
            <p className="mb-2">
              In the <strong>Monthly Payroll</strong> tab:
            </p>
            <ol className="list-decimal pl-5 space-y-1 text-slate-600">
              <li>Click <strong>New Payroll Month</strong> (e.g. November 2026).</li>
              <li>Click <strong>Upload Excel (Cols B-AC)</strong> and select your file.</li>
              <li>The system auto-detects the header row. Review the real-time match badges.</li>
              <li>Click <strong>Confirm & Save</strong>. Records are saved in Firebase Firestore.</li>
              <li>
                <strong>Safety guarantee:</strong> Importing will <em>never</em> automatically dispatch Telegram messages.
              </li>
            </ol>
          </div>

          {/* Step 4: Admin Security */}
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
            <div className="flex items-center gap-2 font-bold text-slate-900 text-sm mb-2">
              <ShieldCheck className="w-4 h-4 text-blue-600" />
              <span>Step 4: Managing Admin Access</span>
            </div>
            <p className="text-slate-600">
              Only email accounts provisioned by the Super Admin on the <strong>Admin Allowlist</strong> can log in with their assigned password. Use the top right shield button to add HR team members, assign initial passwords, or reset access. Unlisted accounts are locked out automatically.
            </p>
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex justify-end">
          <button
            onClick={onClose}
            className="px-4 py-2 text-xs font-semibold text-white bg-slate-800 hover:bg-slate-900 rounded-lg transition"
          >
            {t.close}
          </button>
        </div>
      </div>
    </div>
  );
};
