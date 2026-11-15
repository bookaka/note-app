package httpapi

import "github.com/gin-gonic/gin"

// Engine exposes the Gin engine to tests only, so production code cannot bypass Register.
func (r *Router) Engine() *gin.Engine { return r.engine }
