import React, { Suspense } from 'react';
import { notFound, redirect } from 'next/navigation';
import { getAuthUser, supabaseAdmin } from '@/lib/supabase-server';
import { attachProjectCodes } from '@/lib/projectUtils';
import { ProjectDetailsClient, Project } from '@/components/projects/ProjectDetailsClient';
import { ProjectSkeleton } from '@/components/projects/ProjectSkeleton';

interface PageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}

/**
 * Server Component that fetches project data
 */
async function ProjectDataFetcher({ id }: { id: string }) {
  // 1. Get current user
  const { user, error: authError } = await getAuthUser();
  if (authError || !user) {
    redirect('/login');
  }

  // 2. Fetch project data with same JOINS as admin API for parity
  const { data: projectData, error: projectError } = await supabaseAdmin
    .from('projects')
    .select(`
      *,
      assigned_employee:assigned_employee_id(
        id,
        email,
        name:full_name,
        designation,
        phone_number
      ),
      designer:designer_id(
        id,
        email,
        full_name,
        phone_number
      ),
      site_supervisor:site_supervisor_id(
        id,
        email,
        full_name,
        phone_number
      ),
      creator:created_by(
        id,
        email,
        full_name,
        username
      ),
      project_members(
        user_id,
        users:user_id(
          id,
          email,
          full_name,
          designation,
          phone_number
        )
      )
    `)
    .eq('id', id)
    .single();

  if (projectError || !projectData) {
    console.error('Project fetch error:', projectError);
    return notFound();
  }

  // 3. Simple permission check (can be expanded)
  // For now, we trust the server fetching logic but we could verify roles/members here
  
  if ((projectData as any).created_by && !(projectData as any).creator) {
    const { data: creatorRow } = await supabaseAdmin
      .from('users')
      .select('id, full_name, username, email')
      .eq('id', (projectData as any).created_by)
      .maybeSingle();
    if (creatorRow) (projectData as any).creator = creatorRow;
  }

  let phaseHistoryWithActors: any[] = [];
  try {
    const { data: phaseHistory } = await supabaseAdmin
      .from('audit_logs')
      .select('id, action, actor_user_id, details, created_at')
      .eq('target_type', 'project')
      .eq('target_id', id)
      .eq('action', 'phase_change')
      .order('created_at', { ascending: false });
    const actorIds = Array.from(new Set((phaseHistory || []).map((e: any) => e.actor_user_id).filter(Boolean)));
    const { data: actorRows } = actorIds.length > 0
      ? await supabaseAdmin.from('users').select('id, full_name, username, email').in('id', actorIds)
      : { data: [] };
    const actorMap = new Map((actorRows || []).map((u: any) => [u.id, u]));
    phaseHistoryWithActors = (phaseHistory || []).map((e: any) => ({
      ...e,
      actor: e.actor_user_id ? (actorMap.get(e.actor_user_id) || null) : null,
    }));
  } catch (_) {}

  const projectWithCode = await attachProjectCodes({
    ...projectData,
    phase_history: phaseHistoryWithActors,
  });
  return <ProjectDetailsClient initialProject={projectWithCode as unknown as Project} />;
}

export default async function ProjectPage({ params, searchParams }: PageProps) {
  const resolvedParams = await params;
  const { id } = resolvedParams;

  if (!id) return notFound();

  return (
    <div className="w-full h-full">
      <Suspense fallback={<ProjectSkeleton />}>
        <ProjectDataFetcher id={id} />
      </Suspense>
    </div>
  );
}
