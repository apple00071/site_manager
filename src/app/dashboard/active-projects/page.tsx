'use client';

import { useEffect, useState, useMemo } from 'react';
import Link from 'next/link';
import { FiDownload, FiSearch, FiCheckSquare, FiSquare, FiCalendar, FiRefreshCw } from 'react-icons/fi';
import { useHeaderTitle } from '@/contexts/HeaderTitleContext';
import { useBranch } from '@/contexts/BranchContext';
import { useUserPermissions } from '@/hooks/useUserPermissions';
import { generateActiveProjectsPDF } from '@/lib/reports/activeProjectsPdfGenerator';

const getDesignerName = (project: any): string => {
  return (
    project.assigned_employee?.full_name ||
    project.assigned_employee?.name ||
    project.designer?.full_name ||
    project.designer?.username ||
    'Not Assigned'
  );
};

const getSiteEngineerName = (project: any): string => {
  if (project.site_supervisor?.full_name) return project.site_supervisor.full_name;
  if (project.site_supervisor?.username) return project.site_supervisor.username;
  if (Array.isArray(project.project_members)) {
    const supervisorMember = project.project_members.find((pm: any) => {
      const designation = pm.users?.designation?.toLowerCase() || '';
      return designation.includes('site') || designation.includes('supervisor') || designation.includes('engineer');
    });
    if (supervisorMember?.users?.full_name) return supervisorMember.users.full_name;
    if (supervisorMember?.users?.username) return supervisorMember.users.username;
  }
  return 'Not Assigned';
};

const STATUS_LABELS: Record<string, { label: string; badge: string }> = {
  pending: { label: 'Design Phase', badge: 'bg-amber-50 text-amber-700 border-amber-200' },
  in_progress: { label: 'Execution Phase', badge: 'bg-blue-50 text-blue-700 border-blue-200' },
  on_hold: { label: 'On Hold', badge: 'bg-gray-100 text-gray-700 border-gray-200' },
  handover: { label: 'Handover Phase', badge: 'bg-purple-50 text-purple-700 border-purple-200' },
  completed: { label: 'Completed', badge: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  cancelled: { label: 'Cancelled', badge: 'bg-red-50 text-red-700 border-red-200' },
};

const ACTIVE_STATUSES = new Set(['pending', 'in_progress', 'on_hold', 'handover']);

function getCurrentMonthValue(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function formatMonthLabel(monthValue: string): string {
  const [yearStr, monthStr] = monthValue.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);
  if (!year || !month) return monthValue;
  return new Date(year, month - 1, 1).toLocaleDateString('en-IN', {
    month: 'long',
    year: 'numeric',
  });
}

export default function ActiveProjectsPage() {
  const { setTitle, setSubtitle } = useHeaderTitle();
  const { currentBranch } = useBranch();
  const { hasAnyPermission, isAdmin, isLoading: permLoading } = useUserPermissions();

  const canView = isAdmin || hasAnyPermission(['projects.view', 'projects.view_all', 'reports.view']);

  const [projects, setProjects] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedMonth, setSelectedMonth] = useState<string>(getCurrentMonthValue);
  const [statusFilter, setStatusFilter] = useState<string>('active');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [hasInitializedSelection, setHasInitializedSelection] = useState(false);

  useEffect(() => {
    setTitle('Active Projects');
    setSubtitle('Monthly active projects with Site Engineer & Designer assignments');
    return () => {
      setTitle(null);
      setSubtitle(null);
    };
  }, [setTitle, setSubtitle]);

  const fetchProjects = async () => {
    setLoading(true);
    try {
      const response = await fetch('/api/admin/projects', {
        headers: currentBranch && currentBranch !== 'all' ? { 'x-branch': currentBranch } : {},
      });
      if (response.ok) {
        const data = await response.json();
        setProjects(Array.isArray(data) ? data : []);
      }
    } catch (error) {
      console.error('Failed to fetch projects:', error);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchProjects();
  }, [currentBranch]);

  // Filter projects for selected month, status, and search query
  const filteredProjects = useMemo(() => {
    const [yearStr, monthStr] = selectedMonth.split('-');
    const year = Number(yearStr);
    const month = Number(monthStr);
    const monthEnd = year && month ? new Date(year, month, 0, 23, 59, 59, 999) : null;

    return projects.filter((p) => {
      const status = p.status || 'pending';

      if (statusFilter === 'active') {
        if (!ACTIVE_STATUSES.has(status)) return false;
      } else if (statusFilter !== 'all') {
        if (status !== statusFilter) return false;
      }

      // If a month is selected, exclude projects whose start_date is strictly after that month
      if (monthEnd && p.start_date) {
        const startDate = new Date(p.start_date);
        if (!Number.isNaN(startDate.getTime()) && startDate > monthEnd) {
          return false;
        }
      }

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const designer = getDesignerName(p).toLowerCase();
        const engineer = getSiteEngineerName(p).toLowerCase();
        const matches =
          p.title?.toLowerCase().includes(q) ||
          p.customer_name?.toLowerCase().includes(q) ||
          p.project_code?.toLowerCase().includes(q) ||
          designer.includes(q) ||
          engineer.includes(q);
        if (!matches) return false;
      }

      return true;
    });
  }, [projects, selectedMonth, statusFilter, searchQuery]);

  // Auto-select all visible active projects on initial load or when month/status filter changes
  useEffect(() => {
    if (!loading && (!hasInitializedSelection || selectedIds.size === 0)) {
      setSelectedIds(new Set(filteredProjects.map((p) => p.id)));
      if (filteredProjects.length > 0) {
        setHasInitializedSelection(true);
      }
    }
  }, [loading, filteredProjects, hasInitializedSelection]);

  const handleFilterChange = (newStatus: string) => {
    setStatusFilter(newStatus);
    setHasInitializedSelection(false);
  };

  const handleMonthChange = (newMonth: string) => {
    setSelectedMonth(newMonth);
    setHasInitializedSelection(false);
  };

  const visibleSelectedCount = useMemo(
    () => filteredProjects.filter((p) => selectedIds.has(p.id)).length,
    [filteredProjects, selectedIds]
  );

  const allVisibleSelected =
    filteredProjects.length > 0 && visibleSelectedCount === filteredProjects.length;

  const toggleSelectAll = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        filteredProjects.forEach((p) => next.delete(p.id));
      } else {
        filteredProjects.forEach((p) => next.add(p.id));
      }
      return next;
    });
  };

  const toggleProject = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const handleDownloadPDF = () => {
    const selectedProjects = filteredProjects.filter((p) => selectedIds.has(p.id));
    if (selectedProjects.length === 0) return;

    generateActiveProjectsPDF(
      selectedProjects.map((p) => ({
        title: p.title,
        customer_name: p.customer_name,
        status: p.status || 'pending',
        site_engineer: getSiteEngineerName(p),
        designer: getDesignerName(p),
        start_date: p.start_date,
      })),
      {
        monthLabel: formatMonthLabel(selectedMonth),
      }
    );
  };

  if (!permLoading && !canView) {
    return (
      <div className="p-6 text-center text-gray-500">
        You do not have permission to view active projects.
      </div>
    );
  }

  return (
    <div className="w-full p-4 sm:p-6 space-y-5">
      {/* Header & Controls */}
      <div className="bg-white rounded-xl border border-gray-200 p-4 sm:p-5 shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h1 className="text-lg sm:text-xl font-bold text-gray-900">
              Active Projects — {formatMonthLabel(selectedMonth)}
            </h1>
            <p className="text-xs sm:text-sm text-gray-500 mt-0.5">
              Select or deselect projects below, then download the monthly PDF with Site Engineer &amp; Designer names.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={fetchProjects}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs sm:text-sm font-medium text-gray-700 bg-gray-100 hover:bg-gray-200 rounded-lg transition-colors disabled:opacity-50"
            >
              <FiRefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={handleDownloadPDF}
              disabled={visibleSelectedCount === 0}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs sm:text-sm font-semibold text-gray-900 bg-yellow-400 hover:bg-yellow-500 rounded-lg shadow-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <FiDownload className="w-4 h-4" />
              Download PDF ({visibleSelectedCount})
            </button>
          </div>
        </div>

        {/* Filters */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-gray-100">
          <div className="relative">
            <FiSearch className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search project, client, engineer, designer..."
              className="w-full pl-9 pr-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-yellow-400"
            />
          </div>

          <div className="relative flex items-center">
            <FiCalendar className="w-4 h-4 text-gray-400 absolute left-3 pointer-events-none" />
            <input
              type="month"
              value={selectedMonth}
              onChange={(e) => handleMonthChange(e.target.value)}
              className="w-full pl-9 pr-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-yellow-400 bg-white"
            />
          </div>

          <select
            value={statusFilter}
            onChange={(e) => handleFilterChange(e.target.value)}
            className="w-full px-3 py-2 text-sm border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-yellow-400 bg-white"
          >
            <option value="active">All Active Phases</option>
            <option value="in_progress">Execution Phase Only</option>
            <option value="pending">Design Phase Only</option>
            <option value="handover">Handover Phase Only</option>
            <option value="on_hold">On Hold Only</option>
            <option value="all">All Statuses (incl. Completed)</option>
          </select>
        </div>

        {/* Quick selection bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-600 pt-1">
          <span>
            Showing <strong>{filteredProjects.length}</strong> projects ·{' '}
            <strong>{visibleSelectedCount}</strong> selected for PDF
          </span>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setSelectedIds(new Set(filteredProjects.map((p) => p.id)))}
              className="text-yellow-700 hover:text-yellow-800 font-medium"
            >
              Select All
            </button>
            <span className="text-gray-300">|</span>
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              className="text-gray-600 hover:text-gray-800 font-medium"
            >
              Deselect All
            </button>
          </div>
        </div>
      </div>

      {/* Projects Table */}
      <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-sm text-gray-500">Loading projects...</div>
        ) : filteredProjects.length === 0 ? (
          <div className="p-8 text-center text-sm text-gray-500">
            No projects match the selected filters for {formatMonthLabel(selectedMonth)}.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200 text-sm">
              <thead className="bg-gray-50">
                <tr>
                  <th className="w-10 px-4 py-3 text-left">
                    <button
                      type="button"
                      onClick={toggleSelectAll}
                      className="text-gray-600 hover:text-yellow-600 flex items-center"
                      aria-label={allVisibleSelected ? 'Deselect all' : 'Select all'}
                    >
                      {allVisibleSelected ? (
                        <FiCheckSquare className="w-4 h-4 text-yellow-600" />
                      ) : (
                        <FiSquare className="w-4 h-4" />
                      )}
                    </button>
                  </th>
                  <th className="w-12 px-3 py-3 text-center text-xs font-semibold text-gray-600 uppercase">S.No</th>
                  <th className="px-3 py-3 text-left text-xs font-semibold text-gray-600 uppercase">Project / Client</th>
                  <th className="px-3 py-3 text-left text-xs font-semibold text-gray-600 uppercase">Phase</th>
                  <th className="px-3 py-3 text-left text-xs font-semibold text-gray-600 uppercase">Site Engineer</th>
                  <th className="px-3 py-3 text-left text-xs font-semibold text-gray-600 uppercase">Designer</th>
                  <th className="px-3 py-3 text-left text-xs font-semibold text-gray-600 uppercase">Start Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {filteredProjects.map((project, index) => {
                  const isSelected = selectedIds.has(project.id);
                  const statusInfo = STATUS_LABELS[project.status || 'pending'] || {
                    label: project.status || 'Active',
                    badge: 'bg-gray-100 text-gray-700 border-gray-200',
                  };
                  const engineerName = getSiteEngineerName(project);
                  const designerName = getDesignerName(project);

                  return (
                    <tr
                      key={project.id}
                      onClick={() => toggleProject(project.id)}
                      className={`cursor-pointer transition-colors ${
                        isSelected ? 'bg-yellow-50/40 hover:bg-yellow-50/70' : 'hover:bg-gray-50 opacity-70'
                      }`}
                    >
                      <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleProject(project.id)}
                          className="w-4 h-4 rounded border-gray-300 text-yellow-500 focus:ring-yellow-400 cursor-pointer"
                        />
                      </td>
                      <td className="px-3 py-3 text-center text-xs font-medium text-gray-500">
                        {index + 1}
                      </td>
                      <td className="px-3 py-3">
                        <Link
                          href={`/dashboard/projects/${project.id}`}
                          onClick={(e) => e.stopPropagation()}
                          className="font-medium text-gray-900 hover:text-yellow-700 hover:underline"
                        >
                          {project.title}
                        </Link>
                        {project.customer_name && project.customer_name !== project.title && (
                          <div className="text-xs text-gray-500">{project.customer_name}</div>
                        )}
                      </td>
                      <td className="px-3 py-3 whitespace-nowrap">
                        <span className={`inline-flex px-2 py-0.5 text-xs font-medium rounded-full border ${statusInfo.badge}`}>
                          {statusInfo.label}
                        </span>
                      </td>
                      <td className="px-3 py-3 whitespace-nowrap text-gray-800">
                        <span className={engineerName === 'Not Assigned' ? 'text-gray-400 italic' : 'font-medium'}>
                          {engineerName}
                        </span>
                      </td>
                      <td className="px-3 py-3 whitespace-nowrap text-gray-800">
                        <span className={designerName === 'Not Assigned' ? 'text-gray-400 italic' : 'font-medium'}>
                          {designerName}
                        </span>
                      </td>
                      <td className="px-3 py-3 whitespace-nowrap text-xs text-gray-500">
                        {project.start_date
                          ? new Date(project.start_date).toLocaleDateString('en-IN', {
                              day: '2-digit',
                              month: 'short',
                              year: 'numeric',
                            })
                          : '-'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
