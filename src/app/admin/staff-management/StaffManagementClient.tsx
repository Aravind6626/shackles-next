'use client'

import { useState, useEffect } from 'react'
import {
  createStaffUser,
  assignStaffToEvent,
  removeStaffFromEvent,
  deleteStaffUser,
  listStaffUsers,
  listAvailableEvents,
} from '@/server/actions/staff-management'

type StaffUser = Extract<Awaited<ReturnType<typeof listStaffUsers>>, { success: true }>['data']['staff'][number]
type EventType = Extract<Awaited<ReturnType<typeof listAvailableEvents>>, { success: true }>['data']['events'][number]

export default function VolunteerManagementPage() {
  const [staffUsers, setStaffUsers] = useState<StaffUser[]>([])
  const [events, setEvents] = useState<EventType[]>([])
  const [loading, setLoading] = useState(true)
  const [activeTab, setActiveTab] = useState<'create' | 'assign' | 'list'>('list')
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null)
  const [submitting, setSubmitting] = useState(false)

  // Form states
  const [createForm, setCreateForm] = useState<{
    email: string
    password: string
    firstName: string
    lastName: string
    phone: string
    role: 'VOLUNTEER' | 'COORDINATOR'
  }>({
    email: '',
    password: '',
    firstName: '',
    lastName: '',
    phone: '',
    role: 'VOLUNTEER',
  })

  const [assignForm, setAssignForm] = useState({
    userId: '',
    eventId: '',
  })

  const [confirmRemove, setConfirmRemove] = useState<{ userId: string; eventId: string } | null>(null)
  const [confirmDeleteUserId, setConfirmDeleteUserId] = useState<string | null>(null)

  async function refreshVolunteers() {
    const res = await listStaffUsers()
    if (res.success) setStaffUsers(res.data.staff || [])
  }

  // Load data
  useEffect(() => {
    async function loadData() {
      try {
        const [staffRes, eventsRes] = await Promise.all([
          listStaffUsers(),
          listAvailableEvents(),
        ])

        if (staffRes.success) {
          setStaffUsers(staffRes.data.staff || [])
        } else {
          setMessage({ type: 'error', text: `Failed to load volunteers: ${staffRes.error || 'Unknown error'}` })
        }

        if (eventsRes.success) {
          setEvents(eventsRes.data.events || [])
        } else {
          setMessage({ type: 'error', text: `Failed to load events: ${eventsRes.error || 'Unknown error'}` })
        }
      } catch {
        setMessage({ type: 'error', text: 'Failed to load data' })
      } finally {
        setLoading(false)
      }
    }

    void loadData()
  }, [])

  // Create volunteer/coordinator handler
  async function handleCreateVolunteer(e: React.FormEvent) {
    e.preventDefault()
    setSubmitting(true)
    setMessage(null)
    try {
      const result = await createStaffUser(createForm)

      if (result.success) {
        setMessage({ type: 'success', text: result.data?.message || 'Volunteer account created' })
        setCreateForm({
          email: '',
          password: '',
          firstName: '',
          lastName: '',
          phone: '',
          role: 'VOLUNTEER',
        })
        await refreshVolunteers()
      } else {
        setMessage({
          type: 'error',
          text: typeof result.error === 'string' ? result.error : 'Failed to create volunteer account',
        })
      }
    } catch {
      setMessage({ type: 'error', text: 'Error creating volunteer account' })
    } finally {
      setSubmitting(false)
    }
  }

  // Assign volunteer/coordinator handler
  async function handleAssignVolunteer(e: React.FormEvent) {
    e.preventDefault()
    setSubmitting(true)
    setMessage(null)
    try {
      const result = await assignStaffToEvent(assignForm)

      if (result.success) {
        setMessage({ type: 'success', text: result.data?.message || 'Assigned to event successfully' })
        setAssignForm({ userId: '', eventId: '' })
        await refreshVolunteers()
      } else {
        setMessage({
          type: 'error',
          text: typeof result.error === 'string' ? result.error : 'Failed to assign volunteer',
        })
      }
    } catch {
      setMessage({ type: 'error', text: 'Error assigning volunteer' })
    } finally {
      setSubmitting(false)
    }
  }

  // Remove event assignment handler
  async function handleRemoveAssignment(userId: string, eventId: string) {
    if (!confirmRemove || confirmRemove.userId !== userId || confirmRemove.eventId !== eventId) {
      setConfirmRemove({ userId, eventId })
      setTimeout(() => setConfirmRemove(null), 3000)
      return
    }
    setConfirmRemove(null)

    try {
      const result = await removeStaffFromEvent({ userId, eventId })

      if (result.success) {
        setMessage({ type: 'success', text: result.data?.message || 'Removed from event' })
        await refreshVolunteers()
      } else {
        setMessage({
          type: 'error',
          text: typeof result.error === 'string' ? result.error : 'Failed to remove volunteer from event',
        })
      }
    } catch {
      setMessage({ type: 'error', text: 'Error removing volunteer from event' })
    }
  }

  // Delete volunteer/coordinator account handler
  async function handleDeleteVolunteer(userId: string) {
    if (confirmDeleteUserId !== userId) {
      setConfirmDeleteUserId(userId)
      setTimeout(() => setConfirmDeleteUserId(null), 3000)
      return
    }
    setConfirmDeleteUserId(null)

    try {
      const result = await deleteStaffUser({ userId })
      if (result.success) {
        setMessage({ type: 'success', text: result.data?.message || 'Account deleted' })
        await refreshVolunteers()
      } else {
        setMessage({
          type: 'error',
          text: typeof result.error === 'string' ? result.error : 'Failed to delete account',
        })
      }
    } catch {
      setMessage({ type: 'error', text: 'Error deleting account' })
    }
  }

  if (loading) {
    return <div className="p-8 text-center text-gray-500">Loading volunteers...</div>
  }

  return (
    <div className="min-h-screen bg-gray-50 p-4 sm:p-6 md:p-8">
      <div className="max-w-7xl mx-auto">
        <h1 className="text-3xl font-bold text-gray-900 mb-2">Volunteer Management</h1>
        <p className="text-gray-600 mb-6">Create, manage, and assign volunteers and coordinators to events</p>

        {/* Message Alert */}
        {message && (
          <div
            className={`mb-6 p-4 rounded-lg text-sm font-medium ${
              message.type === 'success'
                ? 'bg-green-50 border border-green-200 text-green-800'
                : 'bg-red-50 border border-red-200 text-red-800'
            }`}
          >
            {message.text}
          </div>
        )}

        {/* Tabs */}
        <div className="mb-6 flex flex-wrap gap-2 border-b border-gray-200">
          <button
            type="button"
            onClick={() => setActiveTab('list')}
            className={`cursor-pointer px-4 py-2 font-semibold ${
              activeTab === 'list'
                ? 'text-blue-600 border-b-2 border-blue-600'
                : 'text-gray-600 hover:text-gray-900'
            }`}
          >
            Volunteers ({staffUsers.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('create')}
            className={`cursor-pointer px-4 py-2 font-semibold ${
              activeTab === 'create'
                ? 'text-blue-600 border-b-2 border-blue-600'
                : 'text-gray-600 hover:text-gray-900'
            }`}
          >
            Create Volunteer
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('assign')}
            className={`cursor-pointer px-4 py-2 font-semibold ${
              activeTab === 'assign'
                ? 'text-blue-600 border-b-2 border-blue-600'
                : 'text-gray-600 hover:text-gray-900'
            }`}
          >
            Assign to Event
          </button>
        </div>

        {/* List Tab */}
        {activeTab === 'list' && (
          <div className="bg-white rounded-lg shadow overflow-hidden">
            {staffUsers.length === 0 ? (
              <div className="p-10 text-center text-gray-500">
                <p className="font-medium">No volunteers or coordinators yet.</p>
                <p className="text-sm mt-1">Use the &ldquo;Create Volunteer&rdquo; tab to add one.</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead className="bg-gray-50 border-b border-gray-200">
                    <tr>
                      <th className="px-6 py-3 text-left text-xs font-semibold uppercase tracking-wide text-gray-600">Name</th>
                      <th className="px-6 py-3 text-left text-xs font-semibold uppercase tracking-wide text-gray-600">Contact</th>
                      <th className="px-6 py-3 text-left text-xs font-semibold uppercase tracking-wide text-gray-600">Role</th>
                      <th className="px-6 py-3 text-left text-xs font-semibold uppercase tracking-wide text-gray-600">Assigned Events</th>
                      <th className="px-6 py-3 text-right text-xs font-semibold uppercase tracking-wide text-gray-600">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200">
                    {staffUsers.map(volunteer => (
                      <tr key={volunteer.id} className="hover:bg-gray-50">
                        <td className="px-6 py-4 text-sm font-medium text-gray-900">
                          {volunteer.firstName} {volunteer.lastName}
                        </td>
                        <td className="px-6 py-4 text-sm text-gray-600">
                          <div>{volunteer.email}</div>
                          {volunteer.phone && <div className="text-xs text-gray-400">{volunteer.phone}</div>}
                        </td>
                        <td className="px-6 py-4 text-sm">
                          <span
                            className={`px-3 py-1 rounded-full text-xs font-semibold ${
                              volunteer.role === 'COORDINATOR'
                                ? 'bg-purple-100 text-purple-800'
                                : 'bg-blue-100 text-blue-800'
                            }`}
                          >
                            {volunteer.role === 'COORDINATOR' ? 'Coordinator' : 'Volunteer'}
                          </span>
                        </td>
                        <td className="px-6 py-4 text-sm">
                          <div className="space-y-1">
                            {volunteer.staffAssignments && volunteer.staffAssignments.length > 0 ? (
                              volunteer.staffAssignments.map(assignment => (
                                <div key={assignment.id} className="flex items-center justify-between gap-3">
                                  <span className="text-gray-700">{assignment.event.name}</span>
                                  <button
                                    type="button"
                                    onClick={() => handleRemoveAssignment(volunteer.id, assignment.eventId)}
                                    className="cursor-pointer text-red-600 hover:text-red-800 text-xs font-semibold"
                                  >
                                    {confirmRemove?.userId === volunteer.id && confirmRemove?.eventId === assignment.eventId ? 'Confirm?' : 'Remove'}
                                  </button>
                                </div>
                              ))
                            ) : (
                              <span className="text-gray-400 text-xs">Not assigned</span>
                            )}
                          </div>
                        </td>
                        <td className="px-6 py-4 text-right text-sm">
                          <button
                            type="button"
                            onClick={() => handleDeleteVolunteer(volunteer.id)}
                            className="cursor-pointer rounded-md border border-red-200 px-3 py-1 text-xs font-semibold text-red-600 hover:bg-red-50"
                          >
                            {confirmDeleteUserId === volunteer.id ? 'Confirm Delete?' : 'Delete'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* Create Tab */}
        {activeTab === 'create' && (
          <div className="bg-white rounded-lg shadow p-6 max-w-2xl">
            <form onSubmit={handleCreateVolunteer} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="vol-first-name" className="block text-sm font-medium text-gray-900 mb-1">First Name</label>
                  <input
                    id="vol-first-name"
                    type="text"
                    value={createForm.firstName}
                    onChange={e => setCreateForm({ ...createForm, firstName: e.target.value })}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500"
                    required
                  />
                </div>
                <div>
                  <label htmlFor="vol-last-name" className="block text-sm font-medium text-gray-900 mb-1">Last Name</label>
                  <input
                    id="vol-last-name"
                    type="text"
                    value={createForm.lastName}
                    onChange={e => setCreateForm({ ...createForm, lastName: e.target.value })}
                    className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500"
                    required
                  />
                </div>
              </div>

              <div>
                <label htmlFor="vol-email" className="block text-sm font-medium text-gray-900 mb-1">Email</label>
                <input
                  id="vol-email"
                  type="email"
                  value={createForm.email}
                  onChange={e => setCreateForm({ ...createForm, email: e.target.value })}
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500"
                  required
                />
              </div>

              <div>
                <label htmlFor="vol-phone" className="block text-sm font-medium text-gray-900 mb-1">Phone</label>
                <input
                  id="vol-phone"
                  type="tel"
                  value={createForm.phone}
                  onChange={e => setCreateForm({ ...createForm, phone: e.target.value })}
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500"
                  required
                />
              </div>

              <div>
                <label htmlFor="vol-password" className="block text-sm font-medium text-gray-900 mb-1">Password</label>
                <input
                  id="vol-password"
                  type="password"
                  value={createForm.password}
                  onChange={e => setCreateForm({ ...createForm, password: e.target.value })}
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500"
                  placeholder="Min 8 characters"
                  minLength={8}
                  required
                />
              </div>

              <div>
                <label htmlFor="vol-role" className="block text-sm font-medium text-gray-900 mb-1">Role</label>
                <select
                  id="vol-role"
                  value={createForm.role}
                  onChange={e => setCreateForm({ ...createForm, role: e.target.value as 'VOLUNTEER' | 'COORDINATOR' })}
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500"
                >
                  <option value="VOLUNTEER">Volunteer</option>
                  <option value="COORDINATOR">Coordinator</option>
                </select>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full cursor-pointer bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-semibold py-2.5 rounded-lg transition"
              >
                {submitting ? 'Creating...' : 'Create Volunteer'}
              </button>
            </form>
          </div>
        )}

        {/* Assign Tab */}
        {activeTab === 'assign' && (
          <div className="bg-white rounded-lg shadow p-6 max-w-2xl">
            <form onSubmit={handleAssignVolunteer} className="space-y-4">
              <div>
                <label htmlFor="assign-volunteer" className="block text-sm font-medium text-gray-900 mb-1">Select Volunteer / Coordinator</label>
                <select
                  id="assign-volunteer"
                  value={assignForm.userId}
                  onChange={e => setAssignForm({ ...assignForm, userId: e.target.value })}
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500"
                  required
                >
                  <option value="">-- Choose a volunteer or coordinator --</option>
                  {staffUsers.map(volunteer => (
                    <option key={volunteer.id} value={volunteer.id}>
                      {volunteer.firstName} {volunteer.lastName} ({volunteer.role === 'COORDINATOR' ? 'Coordinator' : 'Volunteer'})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="assign-event" className="block text-sm font-medium text-gray-900 mb-1">Select Event</label>
                <select
                  id="assign-event"
                  value={assignForm.eventId}
                  onChange={e => setAssignForm({ ...assignForm, eventId: e.target.value })}
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500"
                  required
                >
                  <option value="">-- Choose an event --</option>
                  {events.map(event => (
                    <option key={event.id} value={event.id}>
                      {event.name}
                    </option>
                  ))}
                </select>
              </div>

              {assignForm.userId && (
                <div className="p-3 bg-blue-50 border border-blue-200 rounded-lg">
                  <p className="text-sm text-blue-800">
                    Assigned Role: <span className="font-bold">{staffUsers.find(s => s.id === assignForm.userId)?.role === 'COORDINATOR' ? 'Coordinator' : 'Volunteer'}</span>
                  </p>
                  <p className="text-xs text-blue-600 mt-1">
                    Automatically derived from the selected account&apos;s profile.
                  </p>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                className="w-full cursor-pointer bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-semibold py-2.5 rounded-lg transition"
              >
                {submitting ? 'Assigning...' : 'Assign to Event'}
              </button>
            </form>
          </div>
        )}
      </div>
    </div>
  )
}
