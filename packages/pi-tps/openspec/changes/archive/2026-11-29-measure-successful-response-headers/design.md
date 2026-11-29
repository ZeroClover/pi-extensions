# Design

## Context

Pi calls `after_provider_response` for each reported HTTP attempt. An SDK retry can make another attempt without emitting another `before_provider_request`, so both responses belong to the same measurement.

## Decisions

Filter by HTTP status in the event handler. A 2xx response or 101 upgrade qualifies for timing. The meter already uses the request's monotonic start time and keeps the first qualifying observation. Some transports deliver the stream without reporting an HTTP response, for which the existing optional field accurately represents the missing observation.
