'use client';

import { useAuth } from '@/contexts/AuthContext';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useForm, Controller } from 'react-hook-form';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';
import { CustomDropdown } from '@/components/ui/CustomControls';
import { useUserPermissions } from '@/hooks/useUserPermissions';
import { isSuperAdminUser } from '@/lib/branch-constants';

interface Role {
  id: string;
  name: string;
  description?: string;
  is_system: boolean;
}

const userSchema = z.object({
  full_name: z.string().min(2, 'Full name is required'),
  username: z
    .string()
    .min(3, 'Username must be at least 3 characters')
    .regex(/^[a-zA-Z0-9_.-]+$/, 'Only letters, numbers, underscore, dot and hyphen allowed'),
  email: z.string().email('Please enter a valid email address'),
  designation: z.string().min(2, 'Designation is required').optional().or(z.literal('')),
  role_id: z.string().min(1, 'Please select a role'),
  phone_number: z.string().min(10, 'Phone number must be at least 10 digits').optional().or(z.literal('')),
  branch: z.enum(['Kukatpally', 'AS Rao Nagar']).default('Kukatpally'),
  dob: z.string().optional().or(z.literal('')),
  date_of_joining: z.string().optional().or(z.literal('')),
  emergency_contact_number: z.string().optional().or(z.literal('')),
  blood_group: z.string().optional().or(z.literal('')),
  address: z.string().optional().or(z.literal('')),
  base_salary: z.coerce.number().min(0).default(0),
  hra: z.coerce.number().min(0).default(0),
  special_allowance: z.coerce.number().min(0).default(0),
});

type UserFormValues = z.infer<typeof userSchema>;

export default function NewUserPage() {
  const { isAdmin, user: currentUser } = useAuth();
  const isSuperAdmin = isSuperAdminUser(currentUser);
  const { hasPermission } = useUserPermissions();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [roles, setRoles] = useState<Role[]>([]);
  const [loadingRoles, setLoadingRoles] = useState(true);

  const {
    register,
    handleSubmit,
    control,
    formState: { errors },
    setValue,
    watch,
  } = useForm<UserFormValues>({
    resolver: zodResolver(userSchema) as any,
    defaultValues: {
      role_id: '',
      branch: 'Kukatpally',
      dob: '',
      date_of_joining: '',
      emergency_contact_number: '',
      blood_group: '',
      address: '',
      base_salary: 0,
      hra: 0,
      special_allowance: 0,
    },
  });

  const selectedRoleId = watch('role_id');
  const selectedRoleObj = roles.find(r => r.id === selectedRoleId);
  const isTargetAdmin = (selectedRoleObj?.name || '').toLowerCase().includes('admin');

  // Fetch roles from API
  useEffect(() => {
    const fetchRoles = async () => {
      try {
        const response = await fetch('/api/rbac/roles');
        if (!response.ok) {
          throw new Error('Failed to fetch roles');
        }
        const data = await response.json();
        const allRoles = data.roles || [];
        setRoles(allRoles);

        // Set default to Employee role if exists
        const employeeRole = allRoles.find((r: Role) => r.name.toLowerCase() === 'employee');
        if (employeeRole) {
          setValue('role_id', employeeRole.id);
        } else if (allRoles.length > 0) {
          setValue('role_id', allRoles[0].id);
        }
      } catch (error) {
        console.error('Error fetching roles:', error);
      } finally {
        setLoadingRoles(false);
      }
    };

    fetchRoles();
  }, [setValue]);

  useEffect(() => {
    if (isAdmin === false && !hasPermission('users.create')) {
      router.push('/dashboard');
    }
  }, [isAdmin, hasPermission, router]);

  const onSubmit = async (data: UserFormValues) => {
    setIsLoading(true);
    setError(null);

    try {
      // Find the selected role to get the role name for legacy support
      const selectedRole = roles.find(r => r.id === data.role_id);

      // Call server-side API route to create user
      const response = await fetch('/api/admin/users', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          email: data.email,
          username: data.username,
          full_name: data.full_name,
          designation: data.designation,
          role: selectedRole?.name.toLowerCase() || 'employee', // Legacy field
          role_id: data.role_id, // New role system
          phone_number: data.phone_number || '',
          // Only Super Admin can assign a custom branch. Non-admin defaults to creator's branch.
          branch: isSuperAdmin ? (data.branch || 'Kukatpally') : ((currentUser as any)?.branch || 'Kukatpally'),
          dob: data.dob || null,
          date_of_joining: data.date_of_joining || null,
          emergency_contact_number: data.emergency_contact_number || null,
          blood_group: data.blood_group || null,
          address: data.address || null,
        }),
      });

      const result = await response.json();
      const userId = result.user?.id || result.id; // Support both structures

      if (!response.ok) {
        throw new Error(result.error || 'Failed to create user');
      }

      // Step 2: Create Salary Profile
      if (userId) {
        try {
          const salaryResponse = await fetch('/api/payroll/salary-config', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              user_id: userId,
              base_salary: data.base_salary,
              hra: data.hra,
              special_allowance: data.special_allowance,
            }),
          });

          if (!salaryResponse.ok) {
            console.error('Failed to create salary profile');
            // Don't fail the whole operation, but alert the user
            alert('User created successfully, but salary profile setup failed. You can configure it later from the user edit page.');
          }
        } catch (salaryError) {
          console.error('Error creating salary profile:', salaryError);
          // Continue to redirect even if salary setup fails
        }
      }

      router.push('/dashboard/organization');
    } catch (err: any) {
      console.error('Error creating user:', err);
      setError(err.message || 'Failed to create user. Please try again.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">Add New User</h1>
        <p className="mt-1 text-sm text-gray-500">
          Create a new user account with role-based access control.
        </p>
      </div>

      <div className="bg-white shadow rounded-lg">
        <div className="px-4 py-5 sm:p-6">
          {error && (
            <div className="mb-4 bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit(onSubmit)} className="space-y-6">
            <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
              <div>
                <label htmlFor="full_name" className="block text-sm font-medium text-gray-700">
                  Full Name
                </label>
                <input
                  id="full_name"
                  type="text"
                  {...register('full_name')}
                  placeholder="e.g., John Doe"
                  className="mt-1 block w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-indigo-500 focus:border-indigo-500"
                />
                {errors.full_name && (
                  <p className="mt-1 text-sm text-red-600">{errors.full_name.message}</p>
                )}
              </div>

              <div>
                <label htmlFor="username" className="block text-sm font-medium text-gray-700">
                  Username
                </label>
                <input
                  id="username"
                  type="text"
                  {...register('username')}
                  placeholder="e.g., john.doe"
                  className="mt-1 block w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-indigo-500 focus:border-indigo-500"
                />
                {errors.username && (
                  <p className="mt-1 text-sm text-red-600">{errors.username.message}</p>
                )}
              </div>

              <div>
                <label htmlFor="designation" className="block text-sm font-medium text-gray-700">
                  Designation
                </label>
                <input
                  id="designation"
                  type="text"
                  {...register('designation')}
                  placeholder="e.g., Interior Designer, Project Manager, Carpenter"
                  className="mt-1 block w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-indigo-500 focus:border-indigo-500"
                />
                {errors.designation && (
                  <p className="mt-1 text-sm text-red-600">{errors.designation.message}</p>
                )}
              </div>

              <div>
                <label htmlFor="phone_number" className="block text-sm font-medium text-gray-700">
                  Phone Number
                </label>
                <input
                  id="phone_number"
                  type="tel"
                  {...register('phone_number')}
                  placeholder="e.g., +91 9876543210"
                  className="mt-1 block w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-indigo-500 focus:border-indigo-500"
                />
                {errors.phone_number && (
                  <p className="mt-1 text-sm text-red-600">{errors.phone_number.message}</p>
                )}
              </div>

              <div>
                <label htmlFor="email" className="block text-sm font-medium text-gray-700">
                  Email Address
                </label>
                <input
                  id="email"
                  type="email"
                  {...register('email')}
                  className="mt-1 block w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-indigo-500 focus:border-indigo-500"
                />
                {errors.email && (
                  <p className="mt-1 text-sm text-red-600">{errors.email.message}</p>
                )}
              </div>

              <div>
                <label htmlFor="role_id" className="block text-sm font-medium text-gray-700">
                  Role
                </label>
                <Controller
                  name="role_id"
                  control={control}
                  render={({ field }) => (
                    <CustomDropdown
                      value={field.value}
                      onChange={field.onChange}
                      options={roles.map(r => ({ id: r.id, title: r.name }))}
                      placeholder={loadingRoles ? "Loading roles..." : "Select Role"}
                      disabled={loadingRoles}
                    />
                  )}
                />
                {errors.role_id && (
                  <p className="mt-1 text-sm text-red-600">{errors.role_id.message}</p>
                )}
              </div>

              {!isTargetAdmin && isSuperAdmin && (
                <div>
                  <label htmlFor="branch" className="block text-sm font-medium text-gray-700 mb-1">
                    Assigned Branch / Location <span className="text-rose-500">*</span>
                  </label>
                  <Controller
                    name="branch"
                    control={control}
                    render={({ field }) => (
                      <CustomDropdown
                        value={field.value}
                        onChange={field.onChange}
                        options={[
                          { id: 'Kukatpally', title: 'Kukatpally Branch' },
                          { id: 'AS Rao Nagar', title: 'AS Rao Nagar Branch' },
                        ]}
                        placeholder="Select Branch"
                      />
                    )}
                  />
                  <p className="mt-1 text-xs text-gray-500">
                    The employee will only have access to operations and data under this branch.
                  </p>
                </div>
              )}
            </div>

            <div className="pt-4 border-t border-gray-100">
              <h3 className="text-lg font-medium text-gray-900 mb-4">Personal & Emergency Details</h3>
              <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
                <div>
                  <label htmlFor="dob" className="block text-sm font-medium text-gray-700 mb-1">
                    Date of Birth (DOB)
                  </label>
                  <input
                    id="dob"
                    type="date"
                    {...register('dob')}
                    className="block w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-yellow-500 focus:border-yellow-500 text-sm"
                  />
                  {errors.dob && (
                    <p className="mt-1 text-sm text-red-600">{errors.dob.message}</p>
                  )}
                </div>

                <div>
                  <label htmlFor="date_of_joining" className="block text-sm font-medium text-gray-700 mb-1">
                    Date of Joining
                  </label>
                  <input
                    id="date_of_joining"
                    type="date"
                    {...register('date_of_joining')}
                    className="block w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-yellow-500 focus:border-yellow-500 text-sm"
                  />
                  {errors.date_of_joining && (
                    <p className="mt-1 text-sm text-red-600">{errors.date_of_joining.message}</p>
                  )}
                </div>

                <div>
                  <label htmlFor="blood_group" className="block text-sm font-medium text-gray-700 mb-1">
                    Blood Group
                  </label>
                  <Controller
                    name="blood_group"
                    control={control}
                    render={({ field }) => (
                      <CustomDropdown
                        value={field.value || ''}
                        onChange={field.onChange}
                        options={[
                          { id: 'A+', title: 'A+' },
                          { id: 'A-', title: 'A-' },
                          { id: 'B+', title: 'B+' },
                          { id: 'B-', title: 'B-' },
                          { id: 'AB+', title: 'AB+' },
                          { id: 'AB-', title: 'AB-' },
                          { id: 'O+', title: 'O+' },
                          { id: 'O-', title: 'O-' },
                        ]}
                        placeholder="Select Blood Group"
                      />
                    )}
                  />
                  {errors.blood_group && (
                    <p className="mt-1 text-sm text-red-600">{errors.blood_group.message}</p>
                  )}
                </div>

                <div>
                  <label htmlFor="emergency_contact_number" className="block text-sm font-medium text-gray-700 mb-1">
                    Emergency Contact Number
                  </label>
                  <input
                    id="emergency_contact_number"
                    type="tel"
                    {...register('emergency_contact_number')}
                    placeholder="e.g., +91 9876543210"
                    className="block w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-yellow-500 focus:border-yellow-500 text-sm"
                  />
                  {errors.emergency_contact_number && (
                    <p className="mt-1 text-sm text-red-600">{errors.emergency_contact_number.message}</p>
                  )}
                </div>

                <div>
                  <label htmlFor="address" className="block text-sm font-medium text-gray-700 mb-1">
                    Residential Address
                  </label>
                  <input
                    id="address"
                    type="text"
                    {...register('address')}
                    placeholder="House/Flat No, Street, City, Pincode"
                    className="block w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-yellow-500 focus:border-yellow-500 text-sm"
                  />
                  {errors.address && (
                    <p className="mt-1 text-sm text-red-600">{errors.address.message}</p>
                  )}
                </div>
              </div>
            </div>

            <div className="pt-4 border-t border-gray-100">
              <h3 className="text-lg font-medium text-gray-900 mb-4">Salary Details (Monthly)</h3>
              <div className="grid grid-cols-1 gap-6 sm:grid-cols-3">
                <div>
                  <label htmlFor="base_salary" className="block text-sm font-medium text-gray-700">
                    Base Salary (₹)
                  </label>
                  <input
                    id="base_salary"
                    type="number"
                    {...register('base_salary')}
                    className="mt-1 block w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-yellow-500 focus:border-yellow-500"
                  />
                  {errors.base_salary && (
                    <p className="mt-1 text-sm text-red-600">{errors.base_salary.message}</p>
                  )}
                </div>
                <div>
                  <label htmlFor="hra" className="block text-sm font-medium text-gray-700">
                    HRA (₹)
                  </label>
                  <input
                    id="hra"
                    type="number"
                    {...register('hra')}
                    className="mt-1 block w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-yellow-500 focus:border-yellow-500"
                  />
                  {errors.hra && (
                    <p className="mt-1 text-sm text-red-600">{errors.hra.message}</p>
                  )}
                </div>
                <div>
                  <label htmlFor="special_allowance" className="block text-sm font-medium text-gray-700">
                    Special Allowance (₹)
                  </label>
                  <input
                    id="special_allowance"
                    type="number"
                    {...register('special_allowance')}
                    className="mt-1 block w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-yellow-500 focus:border-yellow-500"
                  />
                  {errors.special_allowance && (
                    <p className="mt-1 text-sm text-red-600">{errors.special_allowance.message}</p>
                  )}
                </div>
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => router.push('/dashboard/organization')}
                className="btn-secondary mr-3"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isLoading || loadingRoles}
                className="btn-primary disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isLoading ? 'Creating...' : 'Create User'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
